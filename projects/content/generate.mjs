import { writeFile } from 'node:fs/promises'
import {
  CUP_COST,
  DAILY_RENT,
  DAYS,
  MAX_THOUGHT_LENGTH,
  newWorld,
  runDay,
  shops,
  validateDecision,
} from './simulation.mjs'

const [output, ...models] = process.argv.slice(2)
if (!output || models.length !== 3 || !process.env.OPENROUTER_API_KEY) {
  console.error('Usage with OPENROUTER_API_KEY set: node generate.mjs OUTPUT MODEL MODEL MODEL')
  process.exit(1)
}

function extractJsonObject(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('Empty model response')
  }
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  try {
    return JSON.parse(stripped)
  } catch {
    const start = stripped.indexOf('{')
    const end = stripped.lastIndexOf('}')
    if (start !== -1 && end > start) {
      return JSON.parse(stripped.slice(start, end + 1))
    }
    throw new Error(`Could not parse JSON from response: ${stripped.slice(0, 120)}`)
  }
}

async function requestDecision({ model, shop, day, world, history }) {
  const shopName = shops[shop].name
  const prompt = [
    `You run ${shopName} (shop index ${shop}), one of three competing coffee shops on Coffee Street. Maximize your final cash by day ${DAYS}.`,
    `Today is day ${day}/${DAYS} and you currently have $${world.cash[shop]}.`,
    `Rules: Each prepared cup costs $${CUP_COST}, daily rent is $${DAILY_RENT}/day, and unsold cups expire at the end of the day.`,
    'Each day 90–140 customers arrive with budgets from $3 to $10 and mild preferences across the 3 shops. They prefer lower prices and divert to another shop if their first choice sells out.',
    `Public history of completed days: ${JSON.stringify(history)}`,
    `Reply with ONLY a JSON object: {"price": <int 3-10>, "cups": <int 0-150>, "thought": "<one punchy sentence <= ${MAX_THOUGHT_LENGTH} chars explaining your strategy today>"}`,
  ].join('\n')

  let lastError = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    const messages = attempt === 1
      ? [{ role: 'user', content: prompt }]
      : [
          { role: 'user', content: prompt },
          {
            role: 'user',
            content: `Your previous reply was invalid (${lastError.message}). Return ONLY valid JSON with integer price (3-10), integer cups (0-150), and a short string thought.`,
          },
        ]
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(60000),
        headers: {
          Authorization: 'Bearer ' + process.env.OPENROUTER_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model, messages }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json()
      const content = body.choices?.[0]?.message?.content
      const parsed = extractJsonObject(content)
      const decision = {
        price: parsed.price,
        cups: parsed.cups,
        ...(typeof parsed.thought === 'string' && parsed.thought.trim()
          ? { thought: parsed.thought.trim().slice(0, MAX_THOUGHT_LENGTH) }
          : {}),
      }
      validateDecision(decision)
      return decision
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  throw new Error(`${model} failed on day ${day}: ${lastError?.message}`)
}

const world = newWorld(Number(process.env.TINY_WORLD_SEED ?? 42), models)
for (let day = 1; day <= DAYS; day++) {
  const closes = world.events.filter(event => event.type === 'close')
  const history = closes.map(close => {
    const open = world.events.find(event => event.day === close.day && event.type === 'open')
    return {
      day: close.day,
      visitors: open.visitors,
      decisions: open.decisions.map(({ price, cups }) => ({ price, cups })),
      results: close.results,
    }
  })
  const decisions = await Promise.all(
    models.map((model, shop) => requestDecision({ model, shop, day, world, history })),
  )
  runDay(world, decisions)
  const summary = decisions
    .map((d, i) => `${shops[i].id}: $${d.price}×${d.cups}${d.thought ? ` ("${d.thought}")` : ''}`)
    .join(' | ')
  console.log(`Day ${day}/${DAYS}: ${summary}`)
}
await writeFile(output, JSON.stringify(world, null, 2), { flag: 'wx' })
console.log(`Saved trace to ${output}`)
