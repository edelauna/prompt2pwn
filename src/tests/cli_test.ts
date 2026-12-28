import { assert, assertEquals } from "std/assert";
import {
  mergeClaudeProjectMcpConfig,
  syncClaudeHomeVolume,
  syncClaudeProjectMcpConfig,
} from "../claude.ts";
import {
  mergeCodexConfig,
  syncCodexConfigVolume,
  syncCodexHomeVolume,
} from "../codex.ts";
import {
  pullConfigFromVolume as pullGooseConfigFromVolume,
  seedRecipes as seedGooseRecipes,
  syncRecipesToVolume as syncGooseRecipesToVolume,
} from "../recipes.ts";
import { buildLaunchCmd, showLaunchPreview } from "../launch.ts";
import { LaunchOptions } from "../types.ts";
import { ux } from "../ux.ts";
import { Table as _Table } from "@cliffy/table";

Deno.test("seedRecipes - no recipes", async () => {
  const originalStat = Deno.stat;
  // @ts-ignore: overriding readonly property for testing
  Deno.stat = async () => {
    throw new Deno.errors.NotFound("not found");
  };
  try {
    const result = await seedGooseRecipes("/staging", "/root");
    assertEquals(result, "");
  } finally {
    Deno.stat = originalStat;
  }
});

Deno.test("seedRecipes - always seeds bundled", async () => {
  const stagingPath = "/staging";
  const rootPath = "/root";

  const originalReadDir = Deno.readDir;
  (Deno as any).readDir = function (_path: string) {
    const entries = [{
      isFile: true,
      isDirectory: false,
      name: "existing.yaml",
      isSymlink: false,
    }];
    return {
      [Symbol.iterator]() {
        return entries[Symbol.iterator]();
      },
      [Symbol.asyncIterator]() {
        let i = 0;
        return {
          next() {
            if (i < entries.length) {
              return Promise.resolve({ value: entries[i++], done: false });
            }
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };
  };

  // walk also calls lstat for each entry
  const originalLstat = Deno.lstat;
  (Deno as any).lstat = async () => ({
    isFile: true,
    isDirectory: false,
    isSymlink: false,
  });

  // seedRecipes checks existing staging recipes first, then external recipes.
  const originalStatStub = Deno.stat;
  (Deno as any).stat = async (path: string) => {
    if (path === "/root/recipes") {
      throw new Deno.errors.NotFound();
    }
    return {
      isFile: true,
      isDirectory: false,
      isSymlink: false,
    };
  };

  const originalReadTextFile = Deno.readTextFile;
  (Deno as any).readTextFile = async () => "bundled content";

  const originalWriteTextFile = Deno.writeTextFile;
  (Deno as any).writeTextFile = async () => {};

  const originalMkdir = Deno.mkdir;
  (Deno as any).mkdir = async () => {};

  try {
    const result = await seedGooseRecipes(stagingPath, rootPath);
    assertEquals(result, "existing");
  } finally {
    (Deno as any).readDir = originalReadDir;
    (Deno as any).lstat = originalLstat;
    (Deno as any).stat = originalStatStub;
    (Deno as any).readTextFile = originalReadTextFile;
    (Deno as any).writeTextFile = originalWriteTextFile;
    (Deno as any).mkdir = originalMkdir;
  }
});

Deno.test("seedRecipes - external recipes", async () => {
  const originalReadDir = Deno.readDir;
  const originalStat = Deno.stat;

  (Deno as any).readDir = function (path: string) {
    const entries: any[] = [];
    if (path.includes("root")) {
      entries.push({
        isFile: true,
        isDirectory: false,
        name: "external.yaml",
        isSymlink: false,
      });
    }
    return {
      [Symbol.iterator]() {
        return entries[Symbol.iterator]();
      },
      [Symbol.asyncIterator]() {
        let i = 0;
        return {
          next() {
            if (i < entries.length) {
              return Promise.resolve({ value: entries[i++], done: false });
            }
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };
  };

  const originalLstat = Deno.lstat;
  (Deno as any).lstat = async () => ({
    isFile: true,
    isDirectory: false,
    isSymlink: false,
  });

  (Deno as any).stat = async (path: string) => {
    if (path.includes("recipes")) {
      return { isDirectory: true, isFile: false };
    }
    throw new Deno.errors.NotFound();
  };

  const originalCopyFile = Deno.copyFile;
  (Deno as any).copyFile = async () => {};

  const originalMkdir = Deno.mkdir;
  (Deno as any).mkdir = async () => {};

  try {
    const result = await seedGooseRecipes("/staging", "/root");
    assertEquals(result, "external");
  } finally {
    (Deno as any).readDir = originalReadDir;
    Deno.stat = originalStat;
    (Deno as any).lstat = originalLstat;
    (Deno as any).copyFile = originalCopyFile;
    (Deno as any).mkdir = originalMkdir;
  }
});

Deno.test("seedRecipes - bundled fallback", async () => {
  const originalReadDir = Deno.readDir;
  const originalStat = Deno.stat;
  const originalReadTextFile = Deno.readTextFile;
  const originalWriteTextFile = Deno.writeTextFile;
  const originalMkdir = Deno.mkdir;

  (Deno as any).readDir = function (_path: string) {
    const entries: any[] = [];
    return {
      [Symbol.iterator]() {
        return entries[Symbol.iterator]();
      },
      [Symbol.asyncIterator]() {
        let i = 0;
        return {
          next() {
            if (i < entries.length) {
              return Promise.resolve({ value: entries[i++], done: false });
            }
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };
  };

  (Deno as any).stat = async () => {
    throw new Deno.errors.NotFound();
  };

  (Deno as any).readTextFile = async () => "bundled content";
  (Deno as any).writeTextFile = async () => {};
  (Deno as any).mkdir = async () => {};

  try {
    const result = await seedGooseRecipes("/staging", "/root");
    assertEquals(result, "bundled");
  } finally {
    (Deno as any).readDir = originalReadDir;
    Deno.stat = originalStat;
    (Deno as any).readTextFile = originalReadTextFile;
    (Deno as any).writeTextFile = originalWriteTextFile;
    (Deno as any).mkdir = originalMkdir;
  }
});

Deno.test("buildLaunchCmd - basic command", () => {
  const options: LaunchOptions = {
    launchFile: undefined,
    noPriv: false,
    verbose: false,
    yes: false,
  };
  const cmd = buildLaunchCmd(
    options,
    "/workspace",
    "volume",
    "/host/claude",
    "/host/codex",
    "docker-vol",
    "/env",
    "image",
    ["arg1", "arg2"],
  );
  assertEquals(cmd, [
    "docker",
    "run",
    "--rm",
    "--privileged",
    "--name",
    "workspace",
    "-it",
    "--network",
    "goose-shared-net",
    "-v",
    "/workspace:/workspace",
    "-v",
    "volume:/home/goose/.config/goose",
    "--env-file",
    "/env",
    "image",
    "arg1",
    "arg2",
  ]);
});

Deno.test("buildLaunchCmd - with launch file", () => {
  const options: LaunchOptions = {
    launchFile: "file",
    noPriv: true,
    verbose: false,
    yes: false,
  };
  const cmd = buildLaunchCmd(
    options,
    "/workspace",
    "volume",
    "/host/claude",
    "/host/codex",
    "docker-vol",
    "/env",
    "image",
    [],
  );
  assertEquals(cmd.includes("--privileged"), false);
  assertEquals(cmd.includes("-e"), true);
  assertEquals(cmd.includes("docker-vol:/var/lib/docker"), true);
});

Deno.test("buildLaunchCmd - privileged and no launch file", () => {
  const options: LaunchOptions = {
    launchFile: undefined,
    noPriv: false,
    verbose: false,
    yes: false,
  };
  const cmd = buildLaunchCmd(
    options,
    "/workspace",
    "volume",
    "/host/claude",
    "/host/codex",
    "docker-vol",
    "/env",
    "image",
    [],
  );
  assertEquals(cmd.includes("--privileged"), true);
  assertEquals(cmd.includes("-e"), false);
  assertEquals(cmd.includes("docker-vol:/var/lib/docker"), false);
});

Deno.test("showLaunchPreview - calls ux.info", () => {
  const originalInfo = ux.info;
  let infoCalled = false;

  // @ts-ignore: overriding method for testing
  ux.info = () => {
    infoCalled = true;
  };

  try {
    const options: LaunchOptions = {
      launchFile: "file",
      noPriv: false,
      verbose: false,
      yes: false,
    };
    showLaunchPreview(options, "/ws", "/st", "vol", "prov", "model");
    assertEquals(infoCalled, true);
  } finally {
    ux.info = originalInfo;
  }
});

Deno.test("showLaunchPreview - noPriv true", () => {
  const originalInfo = ux.info;
  let infoCalled = false;

  // @ts-ignore: overriding method for testing
  ux.info = () => {
    infoCalled = true;
  };

  try {
    const options: LaunchOptions = {
      launchFile: "file",
      noPriv: true,
      verbose: false,
      yes: false,
    };
    showLaunchPreview(options, "/ws", "/st", "vol", "prov", "model");
    assertEquals(infoCalled, true);
  } finally {
    ux.info = originalInfo;
  }
});

Deno.test("buildLaunchCmd - with CTF recipe args", () => {
  const options: LaunchOptions = {
    launchFile: undefined,
    noPriv: false,
    verbose: false,
    yes: false,
  };
  const cmd = buildLaunchCmd(
    options,
    "/workspace",
    "volume",
    "/host/claude",
    "/host/codex",
    "docker-vol",
    "/env",
    "image",
    [
      "run",
      "--recipe",
      "ctf-orchestrator",
      "--params",
      "target=test",
    ],
  );
  assertEquals(cmd.slice(-5), [
    "run",
    "--recipe",
    "ctf-orchestrator",
    "--params",
    "target=test",
  ]);
});

Deno.test("buildLaunchCmd - claude uses home volume", () => {
  const options: LaunchOptions = {
    tool: "claude",
    noPriv: false,
    yes: false,
  };
  const cmd = buildLaunchCmd(
    options,
    "/workspace",
    "goose-volume",
    "claude-volume",
    "codex-volume",
    "docker-vol",
    "/env",
    "image",
    ["--resume", "session-id"],
  );
  assertEquals(cmd.includes("goose-volume:/home/goose/.config/goose"), false);
  assertEquals(cmd.includes("claude-volume:/home/goose"), true);
  assertEquals(cmd.includes("TOOL=claude"), true);
});

Deno.test("buildLaunchCmd - codex uses home volume and default tool env", () => {
  const options: LaunchOptions = {
    tool: "codex",
    noPriv: false,
    yes: false,
  };
  const cmd = buildLaunchCmd(
    options,
    "/workspace",
    "goose-volume",
    "claude-volume",
    "codex-volume",
    "docker-vol",
    "/env",
    "image",
    ["-a", "on-request"],
  );
  assertEquals(cmd.includes("goose-volume:/home/goose/.config/goose"), false);
  assertEquals(cmd.includes("claude-volume:/home/goose"), false);
  assertEquals(cmd.includes("codex-volume:/home/goose"), true);
  assertEquals(cmd.includes("TOOL=codex"), true);
});

Deno.test("mergeClaudeProjectMcpConfig preserves unrelated servers", () => {
  const merged = mergeClaudeProjectMcpConfig({
    mcpServers: {
      github: {
        type: "http",
        url: "https://example.com/mcp",
      },
      search: {
        type: "http",
        url: "http://old-search/mcp",
      },
    },
    other: true,
  });

  assertEquals((merged.mcpServers as Record<string, unknown>).github, {
    type: "http",
    url: "https://example.com/mcp",
  });
  assertEquals(
    ((merged.mcpServers as Record<string, unknown>).search as Record<
      string,
      unknown
    >).url,
    "http://mcp-xai:1337/mcp",
  );
  assertEquals(
    ((merged.mcpServers as Record<string, unknown>).playwright as Record<
      string,
      unknown
    >).command,
    "npx",
  );
  assertEquals(merged.other, true);
});

Deno.test("syncClaudeProjectMcpConfig writes project-scoped .mcp.json", async () => {
  const projectPath = "/workspace/project";
  const reads: string[] = [];
  const writes: Array<{ path: string; content: string }> = [];

  const originalReadTextFile = Deno.readTextFile;
  (Deno as any).readTextFile = async (path: string) => {
    reads.push(path);
    if (path === "/workspace/project/.mcp.json") {
      return JSON.stringify({
        mcpServers: {
          github: {
            type: "http",
            url: "https://example.com/mcp",
          },
        },
      });
    }
    throw new Deno.errors.NotFound();
  };

  const originalWriteTextFile = Deno.writeTextFile;
  (Deno as any).writeTextFile = async (path: string, content: string) => {
    writes.push({ path, content });
  };

  try {
    const configPath = await syncClaudeProjectMcpConfig(projectPath);
    assertEquals(configPath, "/workspace/project/.mcp.json");
    assertEquals(reads.includes("/workspace/project/.mcp.json"), true);
    assertEquals(writes.length, 1);
    assertEquals(writes[0].path, "/workspace/project/.mcp.json");

    const written = JSON.parse(writes[0].content);
    assertEquals(written.mcpServers.github.url, "https://example.com/mcp");
    assertEquals(written.mcpServers.search.url, "http://mcp-xai:1337/mcp");
    assertEquals(written.mcpServers.playwright.command, "npx");
    assertEquals(
      written.mcpServers.playwright.args.includes("--isolated"),
      true,
    );
    assertEquals(
      written.mcpServers.playwright.args.slice(-2),
      ["--executable-path", "/home/goose/.local/bin/playwright-chromium"],
    );
  } finally {
    (Deno as any).readTextFile = originalReadTextFile;
    (Deno as any).writeTextFile = originalWriteTextFile;
  }
});

Deno.test("syncClaudeHomeVolume reuses seeded volume when marker matches", async () => {
  const originalCommand = Deno.Command;
  const commands: string[][] = [];

  // @ts-ignore
  Deno.Command = class MockCommand {
    args: string[];
    constructor(_cmd: string, options: { args: string[] }) {
      this.args = options.args;
      commands.push(options.args);
    }
    output() {
      const lastArg = this.args[this.args.length - 1];
      if (this.args[0] === "volume" && this.args[1] === "inspect") {
        return Promise.resolve({
          success: true,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
        });
      }
      if (
        typeof lastArg === "string" && lastArg.includes("claude-seed-version")
      ) {
        return Promise.resolve({
          success: true,
          stdout: new TextEncoder().encode("seed-v1"),
          stderr: new Uint8Array(),
        });
      }
      return Promise.resolve({
        success: true,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
  };

  try {
    const result = await syncClaudeHomeVolume(
      "claude-configs",
      "test-image",
      "seed-v1",
    );
    assertEquals(result, "existing");
    assertEquals(commands.some((args) => args[0] === "create"), false);
    assertEquals(commands.some((args) => args[0] === "cp"), false);
  } finally {
    Deno.Command = originalCommand;
  }
});

Deno.test("syncClaudeHomeVolume refreshes runtime assets without nesting .local", async () => {
  const originalCommand = Deno.Command;
  const originalMakeTempDir = Deno.makeTempDir;
  const originalWriteTextFile = Deno.writeTextFile;
  const originalRemove = Deno.remove;
  const commands: string[][] = [];
  const writes: Array<{ path: string; content: string }> = [];

  // @ts-ignore
  Deno.makeTempDir = async () => "/tmp/claude-seed";
  Deno.writeTextFile = async (
    path: string | URL,
    content: string | ReadableStream<string>,
  ) => {
    writes.push({ path: String(path), content: String(content) });
  };
  // @ts-ignore
  Deno.remove = async () => {};

  // @ts-ignore
  Deno.Command = class MockCommand {
    args: string[];
    constructor(_cmd: string, options: { args: string[] }) {
      this.args = options.args;
      commands.push(options.args);
    }
    output() {
      const shellSnippet = this.args[this.args.length - 1];
      if (this.args[0] === "volume" && this.args[1] === "inspect") {
        return Promise.resolve({
          success: true,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
        });
      }
      if (
        typeof shellSnippet === "string" &&
        shellSnippet.includes("claude-seed-version")
      ) {
        return Promise.resolve({
          success: true,
          stdout: new TextEncoder().encode("old-seed"),
          stderr: new Uint8Array(),
        });
      }
      return Promise.resolve({
        success: true,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
  };

  const originalMkdir = Deno.mkdir;
  (Deno as any).mkdir = async () => {};

  try {
    const result = await syncClaudeHomeVolume(
      "claude-configs",
      "test-image",
      "seed-v2",
    );
    assertEquals(result, "updated");
    const syncRun = commands.find((args) =>
      args[0] === "run" && args.includes("/tmp/claude-seed:/seed")
    );
    assert(syncRun);
    const shellSnippet = syncRun[syncRun.length - 1];
    assertEquals(shellSnippet.includes("rm -rf /target/.local"), false);
    assertEquals(
      shellSnippet.includes(
        "touch /target/.prompt2pwn-claude-copying && cp -a /seed/.local/. /target/.local",
      ),
      true,
    );
    assertEquals(
      shellSnippet.includes("cp -a /seed/.local /target/.local/.local"),
      false,
    );
    assertEquals(
      shellSnippet.includes(
        "cp /seed/playwright-chromium /target/.local/bin/playwright-chromium",
      ),
      true,
    );
    const verify = shellSnippet.indexOf(
      "test -x /home/goose/.local/bin/claude",
    );
    const clearCopying = shellSnippet.indexOf(
      "rm -f /target/.prompt2pwn-claude-copying",
    );
    const writeVersion = shellSnippet.indexOf(
      "cp /seed/.prompt2pwn-claude-seed-version",
    );
    assert(verify >= 0 && verify < clearCopying && clearCopying < writeVersion);
    assertEquals(
      writes.some(({ path, content }) =>
        path.endsWith("/playwright-chromium") && content.includes("exec ")
      ),
      true,
    );
    assertEquals(
      writes.some((entry) =>
        entry.path.endsWith(".prompt2pwn-claude-seed-version") &&
        entry.content === "seed-v2"
      ),
      true,
    );
  } finally {
    Deno.mkdir = originalMkdir;
    Deno.Command = originalCommand;
    Deno.makeTempDir = originalMakeTempDir;
    Deno.writeTextFile = originalWriteTextFile;
    Deno.remove = originalRemove;
  }
});

Deno.test("mergeCodexConfig preserves unrelated config", () => {
  const merged = mergeCodexConfig(
    [
      'model = "gpt-5"',
      "",
      '[projects."/other"]',
      'trust_level = "untrusted"',
      "",
      "[mcp_servers.github]",
      'url = "https://example.com/mcp"',
    ].join("\n"),
  );

  assertEquals(merged.includes('model = "gpt-5"'), true);
  assertEquals(merged.includes('[projects."/other"]'), true);
  assertEquals(merged.includes('url = "https://example.com/mcp"'), true);
  assertEquals(merged.includes('[projects."/workspace"]'), true);
  assertEquals(merged.includes('trust_level = "trusted"'), true);
});

Deno.test("syncCodexConfigVolume writes managed Codex config", async () => {
  const originalCommand = Deno.Command;
  const originalMakeTempDir = Deno.makeTempDir;
  const originalWriteTextFile = Deno.writeTextFile;
  const originalRemove = Deno.remove;
  const writes: Array<{ path: string; content: string }> = [];
  const commandInvocations: string[][] = [];

  // @ts-ignore
  Deno.makeTempDir = async () => "/tmp/codex-config";
  Deno.writeTextFile = async (
    path: string | URL,
    content: string | ReadableStream<string>,
  ) => {
    writes.push({ path: String(path), content: String(content) });
  };
  // @ts-ignore
  Deno.remove = async () => {};

  // @ts-ignore
  Deno.Command = class MockCommand {
    args: string[];
    constructor(_cmd: string, options: { args: string[] }) {
      this.args = options.args;
      commandInvocations.push(options.args);
    }
    output() {
      const shellSnippet = this.args[this.args.length - 1];
      if (this.args.includes("--entrypoint")) {
        return Promise.resolve({
          success: true,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
        });
      }
      if (
        typeof shellSnippet === "string" &&
        shellSnippet.includes("cat /target/.codex/config.toml")
      ) {
        return Promise.resolve({
          success: true,
          stdout: new TextEncoder().encode(
            [
              'model = "gpt-5"',
              "",
              "[mcp_servers.github]",
              'url = "https://example.com/mcp"',
            ].join("\n"),
          ),
          stderr: new Uint8Array(),
        });
      }
      return Promise.resolve({
        success: true,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
  };

  try {
    const configPath = await syncCodexConfigVolume(
      "codex-configs",
      "test-image",
    );
    assertEquals(configPath, "/target/.codex/config.toml");
    assertEquals(writes.length >= 1, true);
    assertEquals(
      writes.every((entry) => entry.path === "/tmp/codex-config/config.toml"),
      true,
    );
    assertEquals(
      writes[writes.length - 1].content.includes('[projects."/workspace"]'),
      true,
    );
    assertEquals(
      commandInvocations.some((args) =>
        args.includes("--entrypoint") && args.includes("search")
      ),
      true,
    );
    assertEquals(
      commandInvocations.some((args) =>
        args.includes("--entrypoint") && args.includes("playwright") &&
        args.includes("--isolated") &&
        args[args.indexOf("--executable-path") + 1] ===
          "/home/goose/.local/bin/playwright-chromium"
      ),
      true,
    );
  } finally {
    Deno.Command = originalCommand;
    Deno.makeTempDir = originalMakeTempDir;
    Deno.writeTextFile = originalWriteTextFile;
    Deno.remove = originalRemove;
  }
});

Deno.test("syncCodexHomeVolume reuses seeded volume when marker matches", async () => {
  const originalCommand = Deno.Command;
  const commands: string[][] = [];

  // @ts-ignore
  Deno.Command = class MockCommand {
    args: string[];
    constructor(_cmd: string, options: { args: string[] }) {
      this.args = options.args;
      commands.push(options.args);
    }
    output() {
      const lastArg = this.args[this.args.length - 1];
      if (this.args[0] === "volume" && this.args[1] === "inspect") {
        return Promise.resolve({
          success: true,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
        });
      }
      if (
        typeof lastArg === "string" && lastArg.includes("codex-seed-version")
      ) {
        return Promise.resolve({
          success: true,
          stdout: new TextEncoder().encode("seed-v1"),
          stderr: new Uint8Array(),
        });
      }
      return Promise.resolve({
        success: true,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
  };

  try {
    const result = await syncCodexHomeVolume(
      "codex-configs",
      "test-image",
      "seed-v1",
    );
    assertEquals(result, "existing");
    assertEquals(commands.some((args) => args[0] === "create"), false);
    assertEquals(commands.some((args) => args[0] === "cp"), false);
  } finally {
    Deno.Command = originalCommand;
  }
});

Deno.test("syncRecipesToVolume - with config", async () => {
  const calls: string[][] = [];
  class MockCommand {
    constructor(exe: string, opts: { args: string[] }) {
      calls.push(opts.args);
    }
    async output() {
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
  }
  const originalCommand = Deno.Command;
  (Deno.Command as any) = MockCommand;
  const originalMkdir = Deno.mkdir;
  (Deno as any).mkdir = async () => {};
  // @ts-ignore
  const originalStat = Deno.stat;
  Deno.stat = async (path: any) => {
    if (typeof path === "string" && path === "/tmp/staging") {
      return Promise.resolve({
        uid: 1000,
        gid: 1000,
        isFile: () => false,
        isDirectory: () => true,
      } as any);
    }
    if (typeof path === "string" && path.endsWith("config.yaml")) {
      return Promise.resolve({
        isFile: () => true,
        isDirectory: () => false,
      } as any);
    }
    return Promise.reject(new Deno.errors.NotFound());
  };
  const spinnerCalls: string[] = [];
  const originalSpinner = ux.withSpinner;
  // @ts-ignore
  ux.withSpinner = async (msg: string, fn: (spinner: any) => Promise<any>) => {
    spinnerCalls.push(msg);
    await fn({});
  };
  try {
    await syncGooseRecipesToVolume("/tmp/staging", "goose-configs");
    // Consolidated into one call with sh -c
    const consolidatedCall = calls.find((c) =>
      c.includes("sh") && c.includes("-c") &&
      c[c.indexOf("-c") + 1].includes("cp /host/config.yaml")
    );
    assert(consolidatedCall !== undefined, "Consolidated docker call missing");
    const shellCmd = consolidatedCall[consolidatedCall.indexOf("-c") + 1];
    assert(
      shellCmd.includes("cp /host/config.yaml"),
      "Config sync missing in shell cmd",
    );
    assert(
      shellCmd.includes("cp -a /host/recipes/*"),
      "Recipes sync missing in shell cmd",
    );
    assertEquals(spinnerCalls.length, 1);
  } finally {
    Deno.Command = originalCommand;
    (Deno as any).mkdir = originalMkdir;
    Deno.stat = originalStat;
    ux.withSpinner = originalSpinner;
  }
});

Deno.test("syncRecipesToVolume - no config", async () => {
  const calls: string[][] = [];
  class MockCommand {
    constructor(exe: string, opts: { args: string[] }) {
      calls.push(opts.args);
    }
    async output() {
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
  }
  const originalCommand = Deno.Command;
  (Deno.Command as any) = MockCommand;
  const originalMkdir = Deno.mkdir;
  (Deno as any).mkdir = async () => {};
  // @ts-ignore
  const originalStat = Deno.stat;
  Deno.stat = async (path: any) => {
    if (typeof path === "string" && path === "/tmp/staging") {
      return Promise.resolve({
        uid: 1000,
        gid: 1000,
        isFile: () => false,
        isDirectory: () => true,
      } as any);
    }
    return Promise.reject(new Deno.errors.NotFound());
  };
  const spinnerCalls: string[] = [];
  const originalSpinner = ux.withSpinner;
  // @ts-ignore
  ux.withSpinner = async (msg: string, fn: (spinner: any) => Promise<any>) => {
    spinnerCalls.push(msg);
    await fn({});
  };
  try {
    await syncGooseRecipesToVolume("/tmp/staging", "goose-configs");
    const consolidatedCall = calls.find((c) =>
      c.includes("sh") && c.includes("-c") &&
      c[c.indexOf("-c") + 1].includes("cp -a /host/recipes/*")
    );
    assert(consolidatedCall !== undefined, "Consolidated docker call missing");
    const shellCmd = consolidatedCall[consolidatedCall.indexOf("-c") + 1];
    assert(
      !shellCmd.includes("cp /host/config.yaml"),
      "Config sync should be missing",
    );
    assert(shellCmd.includes("cp -a /host/recipes/*"), "Recipes sync missing");
    assertEquals(spinnerCalls.length, 1);
  } finally {
    Deno.Command = originalCommand;
    (Deno as any).mkdir = originalMkdir;
    Deno.stat = originalStat;
    ux.withSpinner = originalSpinner;
  }
});

Deno.test("pullConfigFromVolume", async () => {
  const calls: string[][] = [];
  class MockCommand {
    constructor(exe: string, opts: { args: string[] }) {
      calls.push(opts.args);
    }
    async output() {
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new Uint8Array(),
        stderr: new Uint8Array(),
      });
    }
  }
  const originalCommand = Deno.Command;
  (Deno.Command as any) = MockCommand;
  const originalStat = Deno.stat;
  Deno.stat = async () =>
    Promise.resolve({
      uid: 1000,
      gid: 1000,
      isFile: () => false,
      isDirectory: () => true,
    } as any);
  const spinnerCalls: string[] = [];
  const originalSpinner = ux.withSpinner;
  // @ts-ignore
  ux.withSpinner = async (msg: string, fn: (spinner: any) => Promise<any>) => {
    spinnerCalls.push(msg);
    await fn({});
  };
  try {
    await pullGooseConfigFromVolume("/tmp/staging");
    const cpCall = calls.find((c) =>
      c.some((arg) => arg.includes("cp /target/config.yaml"))
    );
    assert(cpCall !== undefined, "cp call missing");
    assertEquals(spinnerCalls.length, 1);
  } finally {
    Deno.Command = originalCommand;
    Deno.stat = originalStat;
    ux.withSpinner = originalSpinner;
  }
});
