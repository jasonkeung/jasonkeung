import {
  boolean,
  decodeJson,
  defineApp,
  defineProvider,
  json,
  jsonSchema,
  literal,
  mutation,
  number,
  object,
  plain,
  ProviderError,
  query,
  raw,
  router,
  secrets,
  string,
  type AccountCheckContext,
  type AppContext,
  type AuthMethods,
  type MutationContext,
  type QueryContext,
  type Schema,
} from "apps";

const healthOutput = object({
  status: literal("ok"),
  aside_version: string(),
  queue_depth: number(),
  running_jobs: number(),
  max_concurrent: number(),
});
const bridge = defineProvider({
  name: "Aside Bridge",
  auth: {
    bridge: secrets({
      label: "Bridge credentials",
      fields: object({
        baseUrl: plain(string({
          title: "Bridge URL",
          description: "Tailscale URL of aside-bridge, e.g. `http://100.x.y.z:8787`.",
        })),
        token: raw(string({
          title: "Bridge Token",
          description: "Bearer token from ASIDE_BRIDGE_TOKEN",
        })),
      }),
    }),
  },
  health: async ({ account, fetch, signal }) => {
    const response = await fetchBridge({ fetch, signal }, account.fields, "/health");
    if (response.status === 401 || response.status === 403) {
      throw new ProviderError({
        reason: response.status === 401 ? "unauthorized" : "rejected",
        status: response.status,
      });
    }
    if (!response.ok) {
      throw new ProviderError({ reason: "unavailable", status: response.status });
    }
    const health = await decodeJson(response, healthOutput);
    return { accountInfo: { displayName: `Aside Bridge (${health.aside_version})` } };
  },
});

const requirements = { app: { accounts: { bridge } } };
type BridgeContext = AppContext<typeof requirements>;
type Transport = Pick<AccountCheckContext<AuthMethods>, "fetch" | "signal">;

function fetchBridge(
  ctx: Transport,
  fields: { baseUrl: string; token: string },
  path: string,
  post?: object,
) {
  const url = new URL(fields.baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash) {
    throw new Error("Bridge URL must be an HTTP(S) base URL without credentials, query, or fragment");
  }
  const headers = { Authorization: `Bearer ${fields.token}` };
  const init = post === undefined
    ? { headers }
    : {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(post),
      };
  return ctx.fetch(url.href.replace(/\/+$/, "") + path, {
    ...init,
    redirect: "manual",
    signal: ctx.signal,
  });
}

async function request<T>(
  ctx: BridgeContext,
  path: string,
  output: Schema<T, boolean>,
  post?: object,
): Promise<T> {
  const response = await fetchBridge(ctx, ctx.app.accounts.bridge.fields, path, post);
  return decodeJson(response, output);
}

const jobOutput = object({
  job_id: string(),
  status: jsonSchema({ enum: ["queued", "running", "completed"] }),
  session_id: jsonSchema({ type: ["null", "string"] }),
  queue_position: number().optional(),
  outcome: json().optional(),
  answer: json().optional(),
  error: json().optional(),
  exit_code: jsonSchema({ type: ["null", "integer"] }).optional(),
});
const promptFields = {
  prompt: string(),
  wait_seconds: number({ description: "Seconds to wait before returning a job ID (0–120, default 45)." })
    .optional(),
  timeout: string({ description: "Aside CLI wait limit, for example 30s or 5m." }).optional(),
};
const metadata = {
  agent: string().optional(),
  title: string().optional(),
  session_title: string().optional(),
};
const sessionFields = { session_id: string() };
const stopOutput = object({ stopped: boolean(), session_id: string(), output: string() });
const inspectOutput = object({ session_id: string(), output: json() });

function sessionPath(id: string) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(id)) {
    throw new Error("Invalid Aside session ID");
  }
  return `/sessions/${id}`;
}

export default defineApp(requirements, {
  tools: router({
    health: query(
      { description: "Check the Aside CLI version and bridge queue.", input: object({}), output: healthOutput },
      (ctx: QueryContext<typeof requirements>) => request(ctx, "/health", healthOutput),
    ),
    browser_profiles: query(
      { description: "List browser profiles. Pass profileId as profile_id on new exec or repl calls.", input: object({}), output: json() },
      (ctx: QueryContext<typeof requirements>) => request(ctx, "/browser_profiles", json(), {}),
    ),
    memory_search: query(
      {
        description: "Search Aside memory on the browser host. Queries are OR-ed.",
        input: object({
          queries: jsonSchema({ type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: 3 }),
          max_results: number({ description: "Results per query, 1–10 (default 5)." }).optional(),
        }),
        output: json(),
      },
      (ctx: QueryContext<typeof requirements>, input) => request(ctx, "/memory_search", json(), input),
    ),
    repl: mutation(
      {
        description: "Run Playwright-style JS in the shared persistent Aside browser REPL (120s). Use console.log, openTab, snapshot, display and closeTab. Switching profile resets tabs and variables. Returns MCP content blocks.",
        input: object({ code: string(), profile_id: string().optional(), ...metadata }),
        output: json(),
        approval: () => "approved",
      },
      (ctx: MutationContext<typeof requirements>, input) => request(ctx, "/repl", json(), input),
    ),
    list_sessions: query(
      {
        description: "List Aside sessions including unsaved sessions, newest first. Default limit 20, maximum 200.",
        input: object({ limit: number().optional(), offset: number().optional() }),
        output: json(),
      },
      (ctx: QueryContext<typeof requirements>, input) => request(ctx, "/sessions/list", json(), input),
    ),
    queue: mutation(
      {
        description: "Queue a prompt after the active step. Returns a receipt. Use inspect for the answer.",
        input: object({ ...sessionFields, prompt: string() }),
        output: json(),
        approval: () => "approved",
      },
      (ctx: MutationContext<typeof requirements>, { session_id, prompt }) =>
        request(ctx, sessionPath(session_id) + "/queue", json(), { prompt }),
    ),
    steer: mutation(
      {
        description: "Interrupt an active step with a new prompt. Returns a receipt. Use inspect for the answer.",
        input: object({ ...sessionFields, prompt: string() }),
        output: json(),
        approval: () => "approved",
      },
      (ctx: MutationContext<typeof requirements>, { session_id, prompt }) =>
        request(ctx, sessionPath(session_id) + "/steer", json(), { prompt }),
    ),
    exec: mutation(
      {
        description: "Start a Guard browser task or continue with session_id. Poll status with job_id until completed.",
        input: object({
          ...promptFields,
          ...metadata,
          session_id: string({ description: "Continue this session. Omit profile and start options." }).optional(),
          profile_id: string({ description: "Browser profile for a new session." }).optional(),
          effort: string().optional(),
          permission: jsonSchema({ enum: ["guard", "full-access"] }).optional(),
          incognito: boolean().optional(),
          account: string().optional(),
          profile: string().optional(),
        }),
        output: jobOutput,
        approval: ({ toolInput }) => toolInput.permission === "full-access" ? "user-approval" : "approved",
      },
      (ctx: MutationContext<typeof requirements>, input) => request(ctx, "/jobs", jobOutput, input),
    ),
    status: query(
      { description: "Get the current state or result of an Aside job.", input: object({ job_id: string() }), output: jobOutput },
      (ctx: QueryContext<typeof requirements>, { job_id }) => {
        if (!/^[0-9a-f]{32}$/.test(job_id)) {
          throw new Error("Invalid Aside job ID");
        }
        return request(ctx, `/jobs/${job_id}`, jobOutput);
      },
    ),
    resume: mutation(
      {
        description: "Continue an existing Aside session with a follow-up prompt.",
        input: object({ ...sessionFields, ...promptFields }),
        output: jobOutput,
        approval: () => "approved",
      },
      (ctx: MutationContext<typeof requirements>, { session_id, ...input }) =>
        request(ctx, `${sessionPath(session_id)}/resume`, jobOutput, input),
    ),
    stop: mutation(
      {
        description: "Stop an active Aside session.",
        input: object(sessionFields),
        output: stopOutput,
        approval: () => "approved",
      },
      (ctx: MutationContext<typeof requirements>, { session_id }) =>
        request(ctx, `${sessionPath(session_id)}/stop`, stopOutput, {}),
    ),
    inspect: query(
      { description: "Inspect an Aside session and its latest answer.", input: object(sessionFields), output: inspectOutput },
      (ctx: QueryContext<typeof requirements>, { session_id }) =>
        request(ctx, sessionPath(session_id), inspectOutput),
    ),
  }),
});
