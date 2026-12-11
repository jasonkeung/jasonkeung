import { array, boolean, json, literal, object, string, type Infer } from "apps"
import { url, headers } from "./provider.ts"

export const pointer = object({ channel: string(), threadId: string(), messageId: string() })
const name = "messageboard.message.posted"
const notice = object({ method: string() })
const checkpoint = object({ params: object({ cursor: string() }) })
const post = object({
  params: object({
    name: literal(name),
    cursor: string(),
    eventId: string(),
    timestamp: string(),
    data: pointer,
  }),
})
const message = object({
  id: string(),
  text: string().optional(),
  deleted: boolean().optional(),
  author: json().optional(),
  by: json().optional(),
  replyTo: json().optional(),
})
const thread = object({ result: object({ structuredContent: object({ message, replies: array(message) }) }) })
type Connection = {
  fetch: (input: string, init: RequestInit) => Promise<Response>
  signal: AbortSignal
  account: Parameters<typeof headers>[0]
}

async function request(ctx: Connection, method: string, params: object, target: string) {
  const response = await ctx.fetch(url, {
    method: "POST",
    redirect: "manual",
    signal: ctx.signal,
    headers: {
      ...headers(ctx.account),
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "Mcp-Method": method,
      "Mcp-Name": target,
      "MCP-Protocol-Version": "2026-07-28",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  })
  if (!response.ok || !response.body) throw new Error(`Cozy Chat ${method} failed (HTTP ${response.status})`)
  return response
}

async function* frames(response: Response): AsyncGenerator<unknown> {
  if (response.headers.get("content-type")?.includes("application/json")) {
    yield await response.json()
    return
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Missing Chat stream")
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) return
      buffer += decoder.decode(part.value, { stream: true })
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop() ?? ""
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5))
          .join("\n")
        if (data.trim()) yield JSON.parse(data)
      }
      if (buffer.length > 4_000_000) throw new Error("Oversized Chat frame")
    }
  } finally {
    await reader.cancel()
  }
}

export async function next(ctx: Connection, cursor: string | null) {
  const response = await request(ctx, "events/stream", { name, arguments: {}, cursor }, name)
  for await (const frame of frames(response)) {
    const method = notice.parse(frame).method
    if (method === "notifications/events/active" && cursor !== null) continue
    if (method === "notifications/events/active" || method === "notifications/events/heartbeat") {
      return { cursor: checkpoint.parse(frame).params.cursor, post: null }
    }
    if (method === "notifications/events/event") {
      const item = post.parse(frame).params
      return { cursor: item.cursor, post: item }
    }
    throw new Error("Chat stream terminated. Check the linked account and Chat access.")
  }
  throw new Error("Chat stream closed before checkpoint")
}

function authorKind(item: Infer<typeof message>) {
  const author = item.author
  return author && typeof author === "object" && "kind" in author ? author.kind : null
}

export async function recipients(ctx: Connection, data: Infer<typeof pointer>) {
  const tool = "chat_read_thread"
  const response = await request(
    ctx,
    "tools/call",
    {
      name: tool,
      arguments: { message_id: data.threadId, limit: 100 },
    },
    tool,
  )
  for await (const frame of frames(response)) {
    const { message, replies } = thread.parse(frame).result.structuredContent
    const messages = [message, ...replies]
    const source = messages.find((item) => item.id === data.messageId)
    if (!source || source.deleted || authorKind(source) !== "person") return { human: false, mentions: [] }
    const parent = messages.find((item) => item.id === (source.replyTo ?? data.threadId))
    const by = parent?.by
    const profile = by && typeof by === "object" && "profile" in by ? by.profile : null
    const reply =
      parent &&
      !parent.deleted &&
      authorKind(parent) === "agent" &&
      typeof profile === "string" &&
      /^[a-z][a-z0-9-]{0,31}$/i.test(profile)
        ? profile.toLowerCase()
        : undefined
    const text = (source.text ?? "").replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|^>.*$/gm, " ")
    const tags = text.matchAll(/(?:^|[^\w@./-])@([a-z][a-z0-9-]{0,31})(?![\w-])/gi)
    const mentions = [...new Set(Array.from(tags, (tag) => tag[1].toLowerCase()))].slice(0, 32)
    return { human: true, mentions, reply: reply && !mentions.includes(reply) ? reply : undefined }
  }
  throw new Error("Chat thread read ended early")
}
