/**
 * Validator mirroring the custom-mode YAML schema verified against the
 * installed Zoo Code 3.80.1 extension bundle
 * (`/home/dev/.vscode-server/extensions/zoocodeorganization.zoo-code-3.80.1/`):
 *
 * - Root document is `{ customModes: Mode[] }`; duplicate mode slugs are
 *   rejected ("Duplicate mode slugs are not allowed").
 * - `slug` must match /^[a-zA-Z0-9-]+$/; `name` and `roleDefinition` are
 *   required non-empty strings.
 * - `whenToUse`, `description`, `customInstructions`, `source`,
 *   `allowedMcpServers` are optional.
 * - `groups` entries are group names from {read, edit, command, mcp, modes},
 *   optionally `[name, {fileRegex?, description?}]` tuples; duplicate group
 *   names are rejected. `browser` is silently dropped by the extension's
 *   preprocess filter and is therefore invalid in canonical sources.
 * - `allowedMcpServers` is enforced at runtime: when set, only the listed
 *   MCP servers are injected into the mode.
 *
 * This module is the single source of truth for the canonical review mode
 * constants and is shared by the installer (`install_review_mode.ts`) and the
 * tests (`review_mode_test.ts`).
 */

export const REVIEW_MODE_SLUG = "review";

/** Only MCP server required by the review mode (read-only search sidecar). */
export const REVIEW_MODE_MCP_SERVER = "search";

/** Slug of the lightweight review slash command. */
export const ZOO_CODE_REVIEW_COMMAND_SLUG = "zoo-code-review";

/** Verified Zoo Code 3.80.1 custom-mode group identifiers. */
export const ZOO_MODE_GROUPS = [
  "read",
  "edit",
  "command",
  "mcp",
  "modes",
] as const;
export type ZooModeGroup = (typeof ZOO_MODE_GROUPS)[number];

/** Groups the review mode requires; exactly the workflow capabilities. */
export const REVIEW_MODE_GROUPS: readonly ZooModeGroup[] = [
  "read",
  "command",
  "mcp",
];

const SLUG_PATTERN = /^[a-zA-Z0-9-]+$/;

export interface ZooModeGroupRestriction {
  fileRegex?: string;
  description?: string;
}

export type ZooModeGroupEntry =
  | ZooModeGroup
  | [ZooModeGroup, ZooModeGroupRestriction];

export interface ZooCustomMode {
  slug: string;
  name: string;
  roleDefinition: string;
  whenToUse?: string;
  description?: string;
  customInstructions?: string;
  groups: ZooModeGroupEntry[];
  source?: "global" | "project";
  allowedMcpServers?: string[];
}

export interface ZooCustomModesDoc {
  customModes: ZooCustomMode[];
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function groupEntryName(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (
    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string"
  ) {
    return entry[0];
  }
  return undefined;
}

/** Validates a single mode object against the mirrored 3.80.1 schema. */
export function validateZooCustomMode(entry: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(entry)) {
    return { valid: false, errors: ["mode entry must be an object"] };
  }
  const slug = entry.slug;
  if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) {
    errors.push("slug must contain only letters numbers and dashes");
  }
  if (typeof entry.name !== "string" || entry.name.length < 1) {
    errors.push("name is required");
  }
  if (
    typeof entry.roleDefinition !== "string" || entry.roleDefinition.length < 1
  ) {
    errors.push("role definition is required");
  }
  for (const key of ["whenToUse", "description", "customInstructions"]) {
    const value = entry[key];
    if (value !== undefined && typeof value !== "string") {
      errors.push(`${key} must be a string when present`);
    }
  }
  if (entry.source !== undefined) {
    if (
      entry.source !== "global" && entry.source !== "project"
    ) {
      errors.push('source must be "global" or "project" when present');
    }
  }
  if (!Array.isArray(entry.groups)) {
    errors.push("groups must be an array");
  } else {
    const seen = new Set<string>();
    entry.groups.forEach((group, index) => {
      const name = groupEntryName(group);
      if (
        name === undefined ||
        !(ZOO_MODE_GROUPS as readonly string[]).includes(name)
      ) {
        errors.push(`groups[${index}] is not a valid mode group`);
        return;
      }
      if (seen.has(name)) {
        errors.push("duplicate groups are not allowed");
      }
      seen.add(name);
      if (Array.isArray(group)) {
        const restriction = group[1];
        if (!isPlainObject(restriction)) {
          errors.push(`groups[${index}] restriction must be an object`);
        } else {
          if (
            restriction.fileRegex !== undefined &&
            typeof restriction.fileRegex !== "string"
          ) {
            errors.push(`groups[${index}] fileRegex must be a string`);
          } else if (typeof restriction.fileRegex === "string") {
            try {
              new RegExp(restriction.fileRegex);
            } catch {
              errors.push(`groups[${index}] fileRegex is not a valid regex`);
            }
          }
          if (
            restriction.description !== undefined &&
            typeof restriction.description !== "string"
          ) {
            errors.push(`groups[${index}] description must be a string`);
          }
        }
      }
    });
  }
  if (entry.allowedMcpServers !== undefined) {
    if (!Array.isArray(entry.allowedMcpServers)) {
      errors.push("allowedMcpServers must be an array of server names");
    } else {
      entry.allowedMcpServers.forEach((server, index) => {
        if (typeof server !== "string" || server.length === 0) {
          errors.push(`allowedMcpServers[${index}] must be a non-empty string`);
        }
      });
    }
  }
  const allowedKeys = new Set([
    "slug",
    "name",
    "roleDefinition",
    "whenToUse",
    "description",
    "customInstructions",
    "groups",
    "source",
    "allowedMcpServers",
  ]);
  for (const key of Object.keys(entry)) {
    if (!allowedKeys.has(key)) errors.push(`unknown mode field: ${key}`);
  }
  return { valid: errors.length === 0, errors };
}

/** Validates a parsed `custom_modes.yaml` document. */
export function validateZooCustomModesDoc(doc: unknown): ValidationResult {
  if (!isPlainObject(doc)) {
    return { valid: false, errors: ["document root must be an object"] };
  }
  if (!Array.isArray(doc.customModes)) {
    return { valid: false, errors: ["customModes must be an array"] };
  }
  const errors: string[] = [];
  const seenSlugs = new Set<string>();
  doc.customModes.forEach((mode, index) => {
    const result = validateZooCustomMode(mode);
    for (const error of result.errors) {
      errors.push(`customModes[${index}]: ${error}`);
    }
    if (isPlainObject(mode) && typeof mode.slug === "string") {
      if (seenSlugs.has(mode.slug)) {
        errors.push("duplicate mode slugs are not allowed");
      }
      seenSlugs.add(mode.slug);
    }
  });
  return { valid: errors.length === 0, errors };
}

/** Returns the review mode entry from a parsed document, if present. */
export function findModeBySlug(
  doc: ZooCustomModesDoc,
  slug: string,
): ZooCustomMode | undefined {
  return doc.customModes.find((mode) => mode.slug === slug);
}
