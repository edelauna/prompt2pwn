/**
 * Tests for the transactional global installer
 * ([`install_review_mode.ts`](install_review_mode.ts)), executed as a
 * subprocess against temporary directories (settings, commands, and a
 * temporary HOME for the helper destination). Covers: fresh install of the
 * `review` mode, both canonical review commands, and the self-contained
 * pending-review helper; preservation of unrelated content; file modes;
 * idempotent re-runs; timestamped backups plus canonical restore on drifted
 * files; and full restoration on injected faults after every commit point.
 */

import { assertEquals, assertFalse } from "@std/assert";
import { parse as parseYaml } from "yaml";
import {
  findModeBySlug,
  validateZooCustomModesDoc,
  ZooCustomModesDoc,
} from "./review_mode_schema.ts";

const packageDir = new URL(".", import.meta.url);
const installerPath = new URL("install_review_mode.ts", packageDir).pathname;
const canonicalLightCommandUrl = new URL(
  "commands/zoo-code-review.md",
  packageDir,
);
const canonicalPendingCommandUrl = new URL(
  "commands/post-review-comments.md",
  packageDir,
);
const canonicalHelperUrl = new URL(
  "post_pending_review_mutation.ts",
  packageDir,
);

const HELPER_RELATIVE_PATH = ".local/bin/pending_review_mutation.ts";

const UNRELATED_MODE_YAML = `customModes:
  - slug: arch
    name: Architect
    roleDefinition: Plan before building.
    groups:
      - read
unrelatedRootKey:
  keep: me
`;

interface InstallResult {
  code: number;
  stdout: string;
  stderr: string;
}

// Installer subprocesses get HOME pointed at a temp directory. Deno itself
// would otherwise write its module cache into that HOME, so the cache is
// redirected to a dedicated throwaway directory.
let denoCacheDir: string | null = null;

function getDenoCacheDir(): string {
  if (denoCacheDir === null) {
    denoCacheDir = Deno.makeTempDirSync();
    globalThis.addEventListener("unload", () => {
      try {
        Deno.removeSync(denoCacheDir!, { recursive: true });
      } catch {
        // best effort
      }
    });
  }
  return denoCacheDir;
}

function subprocessEnv(homeDir: string): Record<string, string> {
  return {
    ...Deno.env.toObject(),
    HOME: homeDir,
    DENO_DIR: getDenoCacheDir(),
  };
}

async function runInstaller(
  settingsDir: string,
  commandsDir: string,
  homeDir: string,
  ...extraArgs: string[]
): Promise<InstallResult> {
  const command = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--allow-read",
      "--allow-write",
      "--allow-env",
      installerPath,
      "--settings-dir",
      settingsDir,
      "--commands-dir",
      commandsDir,
      ...extraArgs,
    ],
    cwd: packageDir.pathname,
    env: subprocessEnv(homeDir),
    stdout: "piped",
    stderr: "piped",
  });
  const output = await command.output();
  const decoder = new TextDecoder();
  return {
    code: output.code,
    stdout: decoder.decode(output.stdout),
    stderr: decoder.decode(output.stderr),
  };
}

async function backupCount(dir: string): Promise<number> {
  const names = [];
  for await (const entry of Deno.readDir(dir)) {
    if (entry.isFile && entry.name.includes(".bak.")) names.push(entry.name);
  }
  return names.length;
}

async function fileMode(path: string): Promise<number> {
  const stat = await Deno.stat(path);
  return (stat.mode ?? 0) & 0o777;
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Leftover installer temp files under the given roots (missing roots are skipped). */
async function tempResidue(roots: string[]): Promise<string[]> {
  const residue: string[] = [];
  for (const root of roots) {
    if (!(await exists(root))) continue;
    const stack = [root];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for await (const entry of Deno.readDir(current)) {
        const full = `${current}/${entry.name}`;
        if (entry.isDirectory) stack.push(full);
        else if (entry.isFile && entry.name.includes(".tmp.")) {
          residue.push(full);
        }
      }
    }
  }
  return residue;
}

interface TempDirs {
  settings: string;
  commands: string;
  home: string;
}

async function makeTempDirs(): Promise<TempDirs> {
  return {
    settings: await Deno.makeTempDir(),
    commands: await Deno.makeTempDir(),
    home: await Deno.makeTempDir(),
  };
}

async function cleanup(dirs: TempDirs): Promise<void> {
  for (const dir of [dirs.settings, dirs.commands, dirs.home]) {
    await Deno.remove(dir, { recursive: true });
  }
}

function helperPath(home: string): string {
  return `${home}/${HELPER_RELATIVE_PATH}`;
}

async function assertCanonicalInstall(
  dirs: TempDirs,
  result: InstallResult,
): Promise<void> {
  assertEquals(result.code, 0, `stderr: ${result.stderr}`);

  const modeText = await Deno.readTextFile(
    `${dirs.settings}/custom_modes.yaml`,
  );
  const doc = parseYaml(modeText) as ZooCustomModesDoc;
  assertEquals(validateZooCustomModesDoc(doc).errors, []);
  assertFalse(findModeBySlug(doc, "review") === undefined);

  for (
    const [slug, canonicalUrl] of [
      ["zoo-code-review", canonicalLightCommandUrl],
      ["post-review-comments", canonicalPendingCommandUrl],
    ] as const
  ) {
    const installed = await Deno.readTextFile(`${dirs.commands}/${slug}.md`);
    assertEquals(
      installed,
      await Deno.readTextFile(canonicalUrl),
      `${slug} must be byte-identical to the canonical source`,
    );
    assertEquals(await fileMode(`${dirs.commands}/${slug}.md`), 0o644);
  }

  const helper = await Deno.readTextFile(helperPath(dirs.home));
  assertEquals(
    helper,
    await Deno.readTextFile(canonicalHelperUrl),
    "the installed helper must be byte-identical to the checked-in source",
  );
  assertEquals(await fileMode(helperPath(dirs.home)), 0o644);
}

Deno.test("installer dry-run writes nothing and creates no directories", async () => {
  const dirs = await makeTempDirs();
  try {
    const result = await runInstaller(
      dirs.settings,
      dirs.commands,
      dirs.home,
      "--dry-run",
    );
    assertEquals(result.code, 0, `stderr: ${result.stderr}`);
    for (const dir of [dirs.settings, dirs.commands, dirs.home]) {
      assertEquals(
        await Array.fromAsync(Deno.readDir(dir)).then((entries) =>
          entries.length
        ),
        0,
      );
    }
    assertEquals(await exists(`${dirs.home}/.local`), false);
    assertEquals(await exists(`${dirs.home}/.local/bin`), false);
    assertEquals(
      await tempResidue([dirs.settings, dirs.commands, dirs.home]),
      [],
    );
  } finally {
    await cleanup(dirs);
  }
});

Deno.test("installer writes the mode, both commands, and the helper; preserves unrelated content", async () => {
  const dirs = await makeTempDirs();
  try {
    await Deno.writeTextFile(
      `${dirs.settings}/custom_modes.yaml`,
      UNRELATED_MODE_YAML,
    );
    await Deno.writeTextFile(
      `${dirs.commands}/keep-me.md`,
      "unrelated command bytes\n",
    );

    const result = await runInstaller(dirs.settings, dirs.commands, dirs.home);
    assertEquals(result.stdout.includes("post-review-comments.md"), true);
    assertEquals(result.stdout.includes("pending_review_mutation.ts"), true);
    await assertCanonicalInstall(dirs, result);

    const doc = parseYaml(
      await Deno.readTextFile(`${dirs.settings}/custom_modes.yaml`),
    ) as ZooCustomModesDoc;
    const arch = findModeBySlug(doc, "arch");
    assertFalse(arch === undefined, "the unrelated mode must survive");
    assertEquals(arch!.roleDefinition, "Plan before building.");
    assertEquals(
      (doc as unknown as Record<string, unknown>).unrelatedRootKey,
      { keep: "me" },
      "unrelated root keys must survive",
    );
    assertEquals(
      await Deno.readTextFile(`${dirs.commands}/keep-me.md`),
      "unrelated command bytes\n",
    );
    assertEquals(await fileMode(`${dirs.settings}/custom_modes.yaml`), 0o600);
    // The seeded mode file changed when the review mode was merged in, so
    // exactly one timestamped backup must exist. The fresh command and helper
    // files never existed before, so no backups appear for them.
    assertEquals(await backupCount(dirs.settings), 1);
    assertEquals(await backupCount(dirs.commands), 0);
    assertEquals(
      await tempResidue([dirs.settings, dirs.commands, dirs.home]),
      [],
      "a successful install leaves no temp-file residue",
    );
  } finally {
    await cleanup(dirs);
  }
});

Deno.test("installer re-runs are idempotent and drifted files are backed up and restored", async () => {
  const dirs = await makeTempDirs();
  try {
    const first = await runInstaller(dirs.settings, dirs.commands, dirs.home);
    assertEquals(first.code, 0, `stderr: ${first.stderr}`);
    assertEquals(await backupCount(dirs.settings), 0);
    assertEquals(await backupCount(dirs.commands), 0);
    assertEquals(await backupCount(`${dirs.home}/.local/bin`), 0);

    const second = await runInstaller(dirs.settings, dirs.commands, dirs.home);
    assertEquals(second.code, 0, `stderr: ${second.stderr}`);
    assertEquals(
      await backupCount(dirs.settings),
      0,
      "identical re-run must not back up",
    );
    assertEquals(
      await backupCount(dirs.commands),
      0,
      "identical re-run must not back up",
    );

    // Drift three artifacts, then verify backups appear and canonical bytes return.
    const modePath = `${dirs.settings}/custom_modes.yaml`;
    const driftedMode = await Deno.readTextFile(modePath);
    await Deno.writeTextFile(
      modePath,
      driftedMode.replace("review", "review-drifted"),
    );
    const commandPath = `${dirs.commands}/post-review-comments.md`;
    await Deno.writeTextFile(commandPath, "tampered\n");
    await Deno.writeTextFile(helperPath(dirs.home), "tampered helper\n");

    const third = await runInstaller(dirs.settings, dirs.commands, dirs.home);
    assertEquals(third.code, 0, `stderr: ${third.stderr}`);
    assertEquals(
      await backupCount(dirs.settings),
      1,
      "the drifted mode file must be backed up",
    );
    assertEquals(
      await backupCount(dirs.commands),
      1,
      "the drifted command must be backed up",
    );
    assertEquals(
      await backupCount(`${dirs.home}/.local/bin`),
      1,
      "the drifted helper must be backed up",
    );
    const restoredMode = parseYaml(
      await Deno.readTextFile(modePath),
    ) as ZooCustomModesDoc;
    assertFalse(findModeBySlug(restoredMode, "review") === undefined);
    assertEquals(
      await Deno.readTextFile(commandPath),
      await Deno.readTextFile(canonicalPendingCommandUrl),
      "the drifted command must be restored to canonical bytes",
    );
    assertEquals(
      await Deno.readTextFile(helperPath(dirs.home)),
      await Deno.readTextFile(canonicalHelperUrl),
      "the drifted helper must be restored to canonical bytes",
    );
  } finally {
    await cleanup(dirs);
  }
});

/**
 * Fault injection contract: on a fresh install there are exactly four commit
 * writes (mode, two commands, helper). Injecting a fault after any of them
 * must restore every already-changed destination and leave nothing behind.
 */
Deno.test("injected fault after every commit point restores all changed destinations", async () => {
  const WRITE_COUNT = 4;
  for (let faultAt = 1; faultAt <= WRITE_COUNT; faultAt++) {
    const dirs = await makeTempDirs();
    try {
      const command = new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "--allow-read",
          "--allow-write",
          "--allow-env",
          installerPath,
          "--settings-dir",
          dirs.settings,
          "--commands-dir",
          dirs.commands,
        ],
        cwd: packageDir.pathname,
        env: {
          ...subprocessEnv(dirs.home),
          MCP_XAI_INSTALL_FAULT_AT: String(faultAt),
        },
        stdout: "piped",
        stderr: "piped",
      });
      const output = await command.output();
      const decoder = new TextDecoder();
      assertEquals(
        output.code,
        3,
        `fault ${faultAt}: stderr: ${decoder.decode(output.stderr)}`,
      );
      const stderr = decoder.decode(output.stderr);
      assertEquals(stderr.includes("Fault injection"), true);

      // Full restoration: no destination may exist after a fresh-install fault.
      assertEquals(
        await exists(`${dirs.settings}/custom_modes.yaml`),
        false,
        `fault ${faultAt}: the mode file must not survive`,
      );
      for (const slug of ["zoo-code-review", "post-review-comments"]) {
        assertEquals(
          await exists(`${dirs.commands}/${slug}.md`),
          false,
          `fault ${faultAt}: ${slug} must not survive`,
        );
      }
      assertEquals(
        await exists(helperPath(dirs.home)),
        false,
        `fault ${faultAt}: the helper must not survive`,
      );

      // Directories the transaction created must be removed again.
      assertEquals(
        await exists(`${dirs.home}/.local`),
        false,
        `fault ${faultAt}: the created .local directory must not survive`,
      );
      assertEquals(
        await exists(`${dirs.home}/.local/bin`),
        false,
        `fault ${faultAt}: the created .local/bin directory must not survive`,
      );
      assertEquals(
        await tempResidue([dirs.settings, dirs.commands, dirs.home]),
        [],
        `fault ${faultAt}: no temp-file residue may survive`,
      );

      // A normal run afterwards must succeed end to end.
      const retry = await runInstaller(dirs.settings, dirs.commands, dirs.home);
      await assertCanonicalInstall(dirs, retry);
    } finally {
      await cleanup(dirs);
    }
  }
});

Deno.test("injected fault mid-run restores seeded destination bytes and original modes exactly", async () => {
  const dirs = await makeTempDirs();
  try {
    await Deno.writeTextFile(
      `${dirs.settings}/custom_modes.yaml`,
      UNRELATED_MODE_YAML,
    );
    await Deno.chmod(`${dirs.settings}/custom_modes.yaml`, 0o644);
    await Deno.writeTextFile(
      `${dirs.commands}/zoo-code-review.md`,
      "original light command bytes\n",
    );
    await Deno.chmod(`${dirs.commands}/zoo-code-review.md`, 0o600);
    await Deno.mkdir(`${dirs.home}/.local/bin`, { recursive: true });
    await Deno.writeTextFile(helperPath(dirs.home), "original helper bytes\n");
    await Deno.chmod(helperPath(dirs.home), 0o640);

    const command = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--allow-read",
        "--allow-write",
        "--allow-env",
        installerPath,
        "--settings-dir",
        dirs.settings,
        "--commands-dir",
        dirs.commands,
      ],
      cwd: packageDir.pathname,
      env: {
        ...subprocessEnv(dirs.home),
        MCP_XAI_INSTALL_FAULT_AT: "3",
      },
      stdout: "piped",
      stderr: "piped",
    });
    const output = await command.output();
    assertEquals(output.code, 3);

    // Every seeded destination must hold its exact original bytes and mode.
    const restoredMode = await Deno.readTextFile(
      `${dirs.settings}/custom_modes.yaml`,
    );
    assertEquals(restoredMode, UNRELATED_MODE_YAML);
    assertEquals(await fileMode(`${dirs.settings}/custom_modes.yaml`), 0o644);
    assertEquals(
      await Deno.readTextFile(`${dirs.commands}/zoo-code-review.md`),
      "original light command bytes\n",
    );
    assertEquals(
      await fileMode(`${dirs.commands}/zoo-code-review.md`),
      0o600,
      "the original file mode must be restored, not the installed mode",
    );
    assertEquals(
      await Deno.readTextFile(helperPath(dirs.home)),
      "original helper bytes\n",
    );
    assertEquals(await fileMode(helperPath(dirs.home)), 0o640);
    // The pending command never existed before, so its creation is undone.
    assertEquals(
      await exists(`${dirs.commands}/post-review-comments.md`),
      false,
    );
    // Seeded directories stay; no residue appears anywhere.
    assertEquals(await exists(`${dirs.home}/.local/bin`), true);
    assertEquals(
      await tempResidue([dirs.settings, dirs.commands, dirs.home]),
      [],
    );
  } finally {
    await cleanup(dirs);
  }
});

/**
 * Verification-phase fault injection: aborting after the n-th verified
 * destination must roll back exactly like a commit-phase fault.
 */
Deno.test("injected fault during verification restores seeded bytes, modes, and directories", async () => {
  const dirs = await makeTempDirs();
  try {
    await Deno.writeTextFile(
      `${dirs.commands}/zoo-code-review.md`,
      "original light command bytes\n",
    );
    await Deno.chmod(`${dirs.commands}/zoo-code-review.md`, 0o600);

    const command = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--allow-read",
        "--allow-write",
        "--allow-env",
        installerPath,
        "--settings-dir",
        dirs.settings,
        "--commands-dir",
        dirs.commands,
      ],
      cwd: packageDir.pathname,
      env: {
        ...subprocessEnv(dirs.home),
        MCP_XAI_INSTALL_VERIFY_FAULT_AT: "2",
      },
      stdout: "piped",
      stderr: "piped",
    });
    const output = await command.output();
    const stderr = new TextDecoder().decode(output.stderr);
    assertEquals(output.code, 3, stderr);
    assertEquals(stderr.includes("aborting during verification"), true);

    assertEquals(
      await exists(`${dirs.settings}/custom_modes.yaml`),
      false,
      "the created mode file must not survive",
    );
    assertEquals(
      await Deno.readTextFile(`${dirs.commands}/zoo-code-review.md`),
      "original light command bytes\n",
    );
    assertEquals(
      await fileMode(`${dirs.commands}/zoo-code-review.md`),
      0o600,
      "the original file mode must be restored",
    );
    assertEquals(
      await exists(`${dirs.commands}/post-review-comments.md`),
      false,
    );
    assertEquals(await exists(helperPath(dirs.home)), false);
    assertEquals(await exists(`${dirs.home}/.local`), false);
    assertEquals(
      await tempResidue([dirs.settings, dirs.commands, dirs.home]),
      [],
    );

    // A normal run afterwards must succeed end to end.
    const retry = await runInstaller(dirs.settings, dirs.commands, dirs.home);
    await assertCanonicalInstall(dirs, retry);
    assertEquals(
      await tempResidue([dirs.settings, dirs.commands, dirs.home]),
      [],
    );
  } finally {
    await cleanup(dirs);
  }
});
