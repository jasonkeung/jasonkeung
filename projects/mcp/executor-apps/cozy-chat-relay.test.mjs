import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { receive } from "./cozy-chat-relay/index.ts"

function fixture(t) {
  const db = new DatabaseSync(":memory:")
  t.after(() => db.close())
  db.exec(readFileSync(new URL("./cozy-chat-relay/migrations/0001_listener.sql", import.meta.url), "utf8"))
  const sql = {
    exec(statement, ...params) {
      const rows = db.prepare(statement).all(...params)
      return { toArray: () => rows }
    },
    transaction(work) {
      db.exec("BEGIN")
      try {
        const result = work()
        db.exec("COMMIT")
        return result
      } catch (error) {
        db.exec("ROLLBACK")
        throw error
      }
    },
  }
  const emitted = []
  const ctx = {
    user: { accounts: { service: { id: "alice", fields: { access_token: "test" } } } },
    signal: new AbortController().signal,
    sql,
    events: { emit: (...args) => emitted.push(args) },
    async fetch(url, init) {
      assert.equal(url, "https://api.cozycommons.dev/mcp")
      assert.equal(init.redirect, "manual")
      const { method, params } = JSON.parse(init.body)
      if (method === "events/stream") {
        const frames = [{ method: "notifications/events/active", params: { cursor: "11" } }]
        if (params.cursor !== null) {
          assert.equal(params.cursor, "11")
          frames.push({
            method: "notifications/events/event",
            params: {
              name: "messageboard.message.posted",
              eventId: "chat_12",
              cursor: "12",
              timestamp: "2026-12-11T00:00:00Z",
              data: { channel: "chat", threadId: "11", messageId: "12", text: "private" },
            },
          })
        }
        const body = frames.map((frame) => "data: " + JSON.stringify(frame) + "\r\n\r\n").join("")
        return new Response(
          new ReadableStream({
            start(controller) {
              for (const byte of new TextEncoder().encode(body)) controller.enqueue(Uint8Array.of(byte))
              controller.close()
            },
          }),
        )
      }
      assert.equal(method, "tools/call")
      assert.equal(params.name, "chat_read_thread")
      assert.equal(params.arguments.message_id, "11")
      return Response.json({
        result: {
          structuredContent: {
            message: { id: "11", author: { kind: "agent" }, by: { profile: "codex" } },
            replies: [ctx.reply],
          },
        },
      })
    },
    reply: {
      id: "12",
      author: { kind: "person" },
      text: "private @Claude @claude `@skip` a@x.com\n> @ignored",
    },
  }
  return { ctx, emitted, state: () => db.prepare("SELECT * FROM listener").get() }
}

test("starts at head, handles split frames, routes once and keeps text out of events", async (t) => {
  const { ctx, emitted, state } = fixture(t)
  await receive(ctx)
  assert.equal(emitted.length, 0)
  assert.equal(state().cursor, "11")
  await Promise.all([receive(ctx), receive(ctx)])
  assert.equal(state().forwarded, 1)
  assert.equal(state().cursor, "12")
  assert.deepEqual(
    emitted.map(([name, data]) => [name, data.agent]),
    [
      ["message.posted", undefined],
      ["agent.replied", "codex"],
      ["agent.mentioned", "claude"],
    ],
  )
  assert.equal(emitted[0][2].filters.human, true)
  assert.equal(emitted[1][2].filters.agent, "codex")
  assert.ok(emitted.every(([, , options]) => options.account === "alice"))
  assert.ok(!JSON.stringify(emitted).includes("private"))
})

test("agent posts never wake agents and an explicit mention supersedes a reply", async (t) => {
  for (const kind of ["agent", "person"]) {
    const { ctx, emitted } = fixture(t)
    ctx.reply = { id: "12", text: "@codex", author: { kind } }
    await receive(ctx)
    await receive(ctx)
    assert.deepEqual(
      emitted.map(([name]) => name),
      kind === "agent" ? ["message.posted"] : ["message.posted", "agent.mentioned"],
    )
  }
})

test("disconnects and failed deliveries leave a resumable cursor", async (t) => {
  const { ctx, state } = fixture(t)
  await receive(ctx)
  ctx.events.emit = () => {
    throw new Error("rejected")
  }
  await assert.rejects(receive(ctx), /rejected/)
  assert.equal(state().cursor, "11")
  ctx.fetch = async () => new Response("private", { status: 401 })
  await assert.rejects(receive(ctx), /HTTP 401/)
  assert.equal(state().cursor, "11")
})
