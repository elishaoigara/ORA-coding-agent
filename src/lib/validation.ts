// ── Request validation ────────────────────────────────────────────────────────
// Centralised zod schemas for every API route. Keeping these in one place
// means the "shape" of a valid request only has to be reasoned about once,
// and every route gets consistent, readable 400 errors instead of hitting
// an upstream provider with malformed data and getting back a confusing
// error three network calls later.
import { z } from "zod";
import { NextResponse } from "next/server";

// ── Shared primitives ─────────────────────────────────────────────────────────
export const repoSchema = z
  .string()
  .trim()
  .min(1, "Repo is required")
  .regex(/^[\w.-]+\/[\w.-]+$/, 'Repo must look like "owner/repo"');

// Deliberately loose: messages coming back from an LLM (assistant turns with
// tool_calls, tool turns with tool_call_id, etc.) have several optional
// OpenAI-specific fields we don't want to hand-model here. We only assert the
// couple of things that actually matter for our own logic downstream.
const chatContentPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().max(80_000) }).strict(),
  z.object({
    type: z.literal("image_url"),
    image_url: z.object({
      // ORA Studio sends a small, locally-compressed preview. Restrict image
      // content to data URLs so this route cannot be used as a remote fetcher.
      url: z.string().max(6_000_000).regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/),
    }).strict(),
  }).strict(),
]);

export const messageSchema = z
  .object({
    role: z.enum(["user", "assistant", "system", "tool"]),
    content: z.union([
      z.string().max(2_100_000),
      z.null(),
      z.array(chatContentPartSchema).max(8),
    ]).optional(),
  })
  .passthrough();

export const injectedFileSchema = z.object({
  path: z.string().min(1).max(1000),
  content: z.string().max(2_000_000, "File too large to inject (max ~2MB)"),
});

// ── /api/chat ──────────────────────────────────────────────────────────────
export const chatRequestSchema = z.object({
  messages: z.array(messageSchema).min(1, "No messages provided"),
  model: z.string().max(200).optional(),
  provider: z.string().max(50).optional(),
  injectedFiles: z.array(injectedFileSchema).max(300, "Too many injected files").optional(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

// ── /api/agent ─────────────────────────────────────────────────────────────
const repositoryPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\0") &&
      !path.split("/").includes(".."),
    "Path must be relative and stay within the repository"
  );

export const agentPlanChangeSchema = z.object({
  action: z.enum(["create", "modify", "delete"]),
  path: repositoryPathSchema,
  reason: z.string().max(2000).default(""),
  details: z.string().max(10_000).default(""),
});

export const agentPlanSchema = z.object({
  summary: z.string().max(5000).default(""),
  approach: z.string().max(20_000).default(""),
  changes: z.array(agentPlanChangeSchema).min(1).max(100),
});

const agentToolCallSchema = z
  .object({
    id: z.string().max(500).optional(),
    type: z.literal("function").optional(),
    function: z
      .object({
        name: z.string().max(200).optional(),
        arguments: z.string().max(2_100_000).optional(),
      })
      .optional(),
  })
  .passthrough();

const agentResumeMessageSchema = z
  .object({
    role: z.enum(["user", "assistant", "system", "tool"]),
    content: z.union([z.string().max(2_100_000), z.null()]).optional(),
    tool_calls: z.array(agentToolCallSchema).max(50).optional(),
    tool_call_id: z.string().max(500).optional(),
  })
  .passthrough();

const stagedFileSchema = z.object({
  path: repositoryPathSchema,
  content: z.union([z.string().max(2_000_000), z.null()]),
  originalContent: z.union([z.string().max(2_000_000), z.null()]).default(null),
  description: z.string().max(2000).default("Agent change"),
  action: z.enum(["create", "modify", "delete"]),
  sha: z.string().max(100).optional(),
});

export const branchSchema = z
  .string()
  .trim()
  .min(1)
  .max(250)
  .refine(
    (branch) =>
      !branch.startsWith("/") &&
      !branch.endsWith("/") &&
      !branch.endsWith(".lock") &&
      !branch.includes("..") &&
      !branch.includes("@{") &&
      !/[\\~^:?*[\]\x00-\x20\x7f]/.test(branch),
    "Invalid branch name"
  );

const agentRequestBase = {
  task: z.string().trim().min(1, "Task is required").max(20_000, "Task description is too long"),
  repo: repoSchema,
  provider: z.string().max(50).optional(),
  model: z.string().max(200).optional(),
  branch: branchSchema.optional(),
  resumeMessages: z.array(agentResumeMessageSchema).max(300).optional(),
  resumeStagedFiles: z.array(stagedFileSchema).max(100).optional(),
};

export const agentRequestSchema = z.discriminatedUnion("phase", [
  z.object({ ...agentRequestBase, phase: z.literal("plan") }),
  z.object({ ...agentRequestBase, phase: z.literal("execute"), plan: agentPlanSchema }),
]);
export type AgentRequest = z.infer<typeof agentRequestSchema>;

// ── /api/github ────────────────────────────────────────────────────────────
const pushFileSchema = z.object({
  path: repositoryPathSchema,
  content: z.union([z.string().max(5_000_000), z.null()]),
  action: z.enum(["create", "modify", "delete"]).optional(),
});

export const githubRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list_branches"), repo: repoSchema }),
  z.object({
    action: z.literal("create_branch"),
    repo: repoSchema,
    branchName: branchSchema,
  }),
  z.object({
    action: z.literal("list_files"),
    repo: repoSchema,
    path: z.string().max(1000).optional(),
  }),
  z.object({
    action: z.literal("file"),
    repo: repoSchema,
    path: z.string().max(1000).optional(),
  }),
  z.object({
    action: z.literal("push_many"),
    repo: repoSchema,
    files: z.array(pushFileSchema).min(1, "No files provided").max(200, "Too many files in one push"),
    message: z.string().max(2000).optional(),
    branch: branchSchema.optional(),
  }),
]);
export type GithubRequest = z.infer<typeof githubRequestSchema>;

// ── /api/conversations ─────────────────────────────────────────────────────
export const conversationSchema = z
  .object({
    id: z.string().min(1),
    updatedAt: z.number(),
  })
  .passthrough(); // title, messages, provider, githubContext, etc. — loose on purpose

export const conversationsSyncSchema = z.object({
  conversations: z.array(conversationSchema).max(5000),
  gistId: z.string().max(200).optional(),
});
export type ConversationsSyncRequest = z.infer<typeof conversationsSyncSchema>;

// ── /api/profile — private Gist-backed personal profile sync ────────────────
const profileSoundPackSchema = z.object({
  id: z.string().trim().min(1).max(80).regex(/^[a-z0-9_-]+$/i),
  name: z.string().trim().min(1).max(80),
  mime: z.enum(["audio/wav", "audio/mpeg", "audio/ogg", "audio/webm"]),
  dataUrl: z.string().regex(/^data:audio\/(wav|mpeg|ogg|webm);base64,[A-Za-z0-9+/=]+$/).max(360_000),
});

const personalProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(60),
});

const profilePromptTemplateSchema = z.object({
  id: z.string().trim().min(1).max(100).regex(/^[a-z0-9_-]+$/i),
  label: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
});

export const profileSyncSchema = z.object({
  gistId: z.string().trim().max(200).optional(),
  appearance: z.object({
    accent: z.enum(["cyan", "magenta", "lime", "amber", "blue", "red"]),
    density: z.enum(["comfortable", "compact"]),
    preset: z.enum(["neon-grid", "synthwave", "toxic-lab", "solar-flare", "deep-space", "blood-moon"]),
    soundEnabled: z.boolean(),
  }),
  soundPacks: z.array(profileSoundPackSchema).max(3),
  customPromptTemplates: z.array(profilePromptTemplateSchema).max(20),
  promptVariables: z.record(z.string().trim().min(1).max(40).regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/), z.string().max(200)).refine((values) => Object.keys(values).length <= 20, "Too many prompt variables"),
  personalProfile: personalProfileSchema,
});
export type ProfileSyncRequest = z.infer<typeof profileSyncSchema>;

// ── Helper: parse-or-400 ──────────────────────────────────────────────────────
/**
 * Parses `raw` against `schema`. Returns the typed data on success, or a
 * ready-to-return NextResponse (400, with a readable message) on failure —
 * so a route can just do:
 *
 *   const parsed = validateOr400(agentRequestSchema, await req.json());
 *   if (parsed instanceof NextResponse) return parsed;
 *   const { task, repo, phase } = parsed;
 *
 * Implementation note: this infers the *schema* type parameter (constrained
 * to extend z.ZodType) and derives the return type via `z.infer<S>`, rather
 * than trying to infer the output type directly through a bare
 * `z.ZodType<T>` parameter position. The latter is more common in examples
 * but loses precision for schemas that mix `.optional()` with `.default()`
 * on nested objects — fields silently widen back to optional even though
 * `.default()` guarantees they're always present after a successful parse.
 */
export function validateOr400<S extends z.ZodType>(
  schema: S,
  raw: unknown
): z.infer<S> | NextResponse {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    const path = first?.path?.length ? ` (${first.path.join(".")})` : "";
    return NextResponse.json(
      { error: `Invalid request${path}: ${first?.message ?? "validation failed"}` },
      { status: 400 }
    );
  }
  return result.data as z.infer<S>;
}
