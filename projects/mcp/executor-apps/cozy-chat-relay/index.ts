import {
  boolean,
  defineApp,
  event,
  mutation,
  number,
  object,
  query,
  router,
  string,
  userCron,
  workflow,
  type MutationContext,
  type QueryContext,
  type WorkflowContext,
} from "apps"
import { next, pointer, recipients } from "./feed.ts"
import { provider } from "./provider.ts"

const filters = { channel: string(), threadId: string() }
const requirements = {
  user: { accounts: { service: provider } },
  events: {
    "message.posted": event({
      description: "Cozy Chat post or reply. Read threadId through Cozy Commons chat_read_thread.",
      payload: pointer,
      filters: { ...filters, human: boolean() },
    }),
    "agent.replied": event({
      description:
        "A human replied to an agent post without mentioning it. Filter by lowercase agent profile.",
      payload: object({ ...pointer.fields, agent: string() }),
      filters: { ...filters, agent: string() },
    }),
    "agent.mentioned": event({
      description: "A human mentioned @agent in Cozy Chat. Filter by lowercase agent without @.",
      payload: object({ ...pointer.fields, agent: string() }),
      filters: { ...filters, agent: string() },
    }),
  },
}
type Read = QueryContext<typeof requirements>
type Write = MutationContext<typeof requirements>
type State = { cursor: string; checked_at: number; forwarded: number }
const empty = object({})

function state(ctx: Pick<Read, "sql" | "user">) {
  return ctx.sql
    .exec<State>(
      "SELECT cursor, checked_at, forwarded FROM listener WHERE account = ?",
      ctx.user.accounts.service.id,
    )
    .toArray()[0]
}

const status = query(
  { input: empty, description: "Last successful Cozy Chat relay checkpoint and post count." },
  async (ctx: Read) => state(ctx) ?? null,
)

export async function receive(ctx: Write) {
  const account = ctx.user.accounts.service
  const connection = { account, fetch: ctx.fetch, signal: ctx.signal }
  const before = state(ctx)?.cursor ?? null
  const { cursor, post } = await next(connection, before)
  const targets = post ? await recipients(connection, post.data) : null
  return ctx.sql.transaction(() => {
    const now = Date.now()
    if ((state(ctx)?.cursor ?? null) !== before) return now
    if (post && targets) {
      const { channel, threadId } = post.data
      const options = { account: account.id, occurredAt: Date.parse(post.timestamp) }
      const id = account.id + ":" + post.eventId
      ctx.events.emit("message.posted", post.data, {
        ...options,
        id,
        filters: { channel, threadId, human: targets.human },
      })
      if (targets.reply) {
        const agent = targets.reply
        ctx.events.emit(
          "agent.replied",
          { ...post.data, agent },
          {
            ...options,
            id: id + ":reply:" + agent,
            filters: { channel, threadId, agent },
          },
        )
      }
      for (const agent of targets.mentions) {
        ctx.events.emit(
          "agent.mentioned",
          { ...post.data, agent },
          {
            ...options,
            id: id + ":" + agent,
            filters: { channel, threadId, agent },
          },
        )
      }
    }
    ctx.sql.exec(
      `INSERT INTO listener(account, cursor, checked_at, forwarded) VALUES (?, ?, ?, ?)
         ON CONFLICT(account) DO UPDATE SET cursor = excluded.cursor, checked_at = excluded.checked_at,
           forwarded = listener.forwarded + excluded.forwarded`,
      account.id,
      cursor,
      now,
      post ? 1 : 0,
    )
    return now
  })
}

const listen = mutation(
  { input: empty, description: "Receive one Cozy Chat notification or heartbeat." },
  receive,
)

const relay = workflow(
  { input: object({ until: number() }) },
  async ({ step }: WorkflowContext<typeof requirements>, { until }) => {
    for (let i = 0; i < 80; i++) {
      const checked = await step.runMutation(
        "listen-" + i,
        listen,
        {},
        {
          timeout: "40 seconds",
          retries: { limit: 1, delay: "3 seconds" },
        },
      )
      if (checked >= until) break
    }
    return null
  },
)

const connect = mutation(
  { input: empty, description: "Start this minute's bounded Chat listener." },
  async (ctx: Write) => {
    const minute = Math.floor(Date.now() / 60000)
    const run = await ctx.workflows.start({
      workflow: "relay",
      key: ctx.user.accounts.service.id + ":" + minute,
      input: { until: (minute + 1) * 60000 },
    })
    return run.id
  },
)

export default defineApp(requirements, {
  tools: router({ connect, listen, status }),
  workflows: { relay },
  schedules: { chat: userCron({ expression: "* * * * *" }, connect, {}) },
})
