'use strict'
const http = require('http')
const net = require('net')
const crypto = require('crypto')
const { Kafka, logLevel, Partitioners } = require('kafkajs')

const BROKER = (process.env.KAFKA_BROKER || '').trim()
const TOPIC = (process.env.KAFKA_TOPIC || '').trim() || 'trial'
const PORT = Number(process.env.PORT) || 8080

const IDLE_INTERVAL_MS = 10 * 60 * 1000
const MAX_BURST_BYTES = 200 * 1000 * 1000
const BATCH_BYTES = 800 * 1000

const runId = crypto.randomBytes(6).toString('hex')
const groupId = `trial-${runId}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const now = () => new Date().toISOString()
const within = (promise, ms) => Promise.race([Promise.resolve(promise).catch(() => {}), sleep(ms)])

const stats = {
  configured: BROKER !== '',
  broker: BROKER || null,
  topic: TOPIC,
  runId,
  startedAt: now(),
  produced: 0,
  produceErrors: 0,
  consumed: 0,
  gaps: 0,
  duplicates: 0,
  lastProducedAt: null,
  lastConsumedAt: null,
  lag: 0,
  idle: { calls: 0, ok: 0, failed: 0, reconnects: 0, lastOkAt: null, closed: 0, lastClosedAt: null },
  connections: 0,
  disconnects: 0,
  sessions: 0,
  errors: {},
  lastError: null,
  advertised: [],
}

const logged = new Set()
function log(line) {
  console.log(`kafka-trial-client: ${line}`)
}
function fail(kind, error) {
  const text = String((error && error.message) || error).slice(0, 300)
  stats.errors[kind] = (stats.errors[kind] || 0) + 1
  stats.lastError = { text: `${kind}: ${text}`, at: now() }
  const key = `${kind}: ${text}`
  if (!logged.has(key)) {
    if (logged.size >= 200) logged.clear()
    logged.add(key)
    log(`error ${key}`)
  }
}

// Every TCP connection of the client passes through here, so that it can be counted.
function socketFactory({ keepAlive, onOpen, onClose }) {
  return ({ host, port, onConnect }) => {
    let open = false
    const socket = net.connect({ host, port }, () => {
      open = true
      stats.connections += 1
      if (onOpen) onOpen()
      onConnect()
    })
    if (keepAlive) socket.setKeepAlive(true, 60000)
    socket.once('close', () => {
      if (!open) return
      stats.disconnects += 1
      if (onClose) onClose()
    })
    return socket
  }
}

function newKafka(name, factoryOptions) {
  return new Kafka({
    clientId: `kafka-trial-${name}`,
    brokers: [BROKER],
    connectionTimeout: 5000,
    requestTimeout: 30000,
    retry: { retries: 5, initialRetryTime: 300, maxRetryTime: 5000 },
    socketFactory: socketFactory(factoryOptions),
    logLevel: logLevel.ERROR,
    logCreator: () => ({ log }) => fail('library', `${log.message}${log.error ? ` (${log.error})` : ''}`),
  })
}

function learn(cluster) {
  stats.advertised = cluster.brokers.map((b) => `${b.host}:${b.port}`)
}

// ---- producing and consuming ----

let session = null // the current producer and consumer
let nextSeq = 0 // only advances when the broker has acknowledged
let sendChain = Promise.resolve() // one send at a time keeps the order
let expectedSeq = 0
let produceFailuresInARow = 0
let stopping = false

function send(count, size) {
  const result = sendChain.then(async () => {
    const current = session
    if (!current || !current.ready) throw new Error('not connected to the broker')
    const pad = 'x'.repeat(size)
    const messages = []
    for (let i = 0; i < count; i += 1) {
      const head = `${runId}:${nextSeq + i}:`
      messages.push({ value: head + pad.slice(head.length) })
    }
    try {
      await current.producer.send({ topic: TOPIC, acks: -1, messages })
    } catch (error) {
      stats.produceErrors += 1
      produceFailuresInARow += 1
      fail('produce', error)
      throw error
    }
    produceFailuresInARow = 0
    nextSeq += count
    stats.produced += count
    stats.lastProducedAt = now()
  })
  sendChain = result.catch(() => {})
  return result
}

function consume(value) {
  const [run, seqText] = value.toString('latin1', 0, 48).split(':')
  if (run !== runId) return // left over from an earlier run
  const seq = Number(seqText)
  if (seq < expectedSeq) {
    stats.duplicates += 1
    return
  }
  stats.gaps += seq - expectedSeq
  expectedSeq = seq + 1
  stats.consumed += 1
  stats.lastConsumedAt = now()
}

async function ensureTopic(kafka) {
  const admin = kafka.admin()
  try {
    await admin.connect()
    learn(await admin.describeCluster())
    const topics = await admin.listTopics()
    if (!topics.includes(TOPIC)) {
      await admin.createTopics({
        waitForLeaders: true,
        topics: [{ topic: TOPIC, numPartitions: 1, replicationFactor: 1 }],
      })
    }
  } finally {
    await within(admin.disconnect(), 2000)
  }
}

// Runs one producer and consumer until something is badly wrong, then returns.
async function runSession() {
  const kafka = newKafka('data', { keepAlive: true })
  await ensureTopic(kafka)

  const producer = kafka.producer({
    createPartitioner: Partitioners.DefaultPartitioner,
    allowAutoTopicCreation: false,
  })
  const consumer = kafka.consumer({ groupId, allowAutoTopicCreation: false, maxWaitTimeInMs: 1000 })
  const current = { producer, consumer, ready: false, broken: null, lastFetch: Date.now() }
  session = current
  try {
    consumer.on(consumer.events.CRASH, ({ payload }) => {
      fail('consumer-crash', payload.error)
      if (!payload.restart) current.broken = 'consumer stopped'
    })
    consumer.on(consumer.events.FETCH, () => {
      current.lastFetch = Date.now()
    })
    await producer.connect()
    await consumer.connect()
    // fromBeginning with a group of its own: nothing sent before the join is missed.
    await consumer.subscribe({ topic: TOPIC, fromBeginning: true })
    await consumer.run({
      eachMessage: async ({ message }) => {
        if (session === current && message.value) consume(message.value)
      },
    })
    current.ready = true
    stats.sessions += 1
    produceFailuresInARow = 0
    log(`connected advertised=${stats.advertised.join(',')}`)

    while (!stopping && !current.broken) {
      await sleep(1000)
      if (produceFailuresInARow >= 3) current.broken = 'sends keep failing'
      if (Date.now() - current.lastFetch > 60000) current.broken = 'no fetch for 60 s'
    }
    if (!stopping) fail('session', current.broken)
  } finally {
    current.ready = false
    await within(Promise.all([consumer.disconnect(), producer.disconnect()]), 3000)
    if (session === current) session = null
  }
}

async function dataLoop() {
  let backoff = 1000
  while (!stopping) {
    const started = Date.now()
    try {
      await runSession()
    } catch (error) {
      fail('connect', error)
    }
    if (Date.now() - started > 60000) backoff = 1000
    if (stopping) return
    await sleep(backoff)
    backoff = Math.min(backoff * 2, 15000)
  }
}

async function tickLoop() {
  while (!stopping) {
    if (session && session.ready) send(1, 64).catch(() => {})
    // Do not queue a second tick behind a slow send.
    await sleep(1000)
    await sendChain
  }
}

// ---- the idle connection ----

let idleOpened = 0
let idleBaseline = null // connections used up to the first good call

async function idleLoop() {
  const kafka = newKafka('idle', {
    keepAlive: false,
    onOpen: () => {
      idleOpened += 1
      if (idleBaseline !== null) stats.idle.reconnects = idleOpened - idleBaseline
    },
    onClose: () => {
      stats.idle.closed += 1
      stats.idle.lastClosedAt = now()
    },
  })
  const admin = kafka.admin()
  let connected = false
  while (!stopping) {
    let ok = false
    stats.idle.calls += 1
    try {
      if (!connected) {
        await admin.connect()
        connected = true
      }
      learn(await admin.describeCluster())
      ok = true
    } catch (error) {
      fail('idle', error)
    }
    if (ok) {
      stats.idle.ok += 1
      stats.idle.lastOkAt = now()
      if (idleBaseline === null) idleBaseline = idleOpened
    } else {
      stats.idle.failed += 1
    }
    // Before the first good call try often, afterwards only every 10 minutes.
    await sleep(idleBaseline === null ? 10000 : IDLE_INTERVAL_MS)
  }
}

// ---- HTTP ----

function snapshot() {
  stats.lag = stats.produced - stats.consumed
  return stats
}

function summary() {
  const s = snapshot()
  if (!s.configured) return 'not configured (set KAFKA_BROKER)'
  return (
    `broker=${s.broker} connected=${Boolean(session && session.ready)} produced=${s.produced} ` +
    `consumed=${s.consumed} lag=${s.lag} gaps=${s.gaps} duplicates=${s.duplicates} ` +
    `produceErrors=${s.produceErrors} idle=${s.idle.ok}/${s.idle.calls} idleReconnects=${s.idle.reconnects}`
  )
}

function reply(res, status, body) {
  const json = typeof body !== 'string'
  res.writeHead(status, { 'content-type': json ? 'application/json' : 'text/plain; charset=utf-8' })
  res.end(json ? `${JSON.stringify(body, null, 2)}\n` : `${body}\n`)
}

let bursting = false
async function burst(url, res) {
  if (!BROKER) return reply(res, 409, { error: 'not configured' })
  if (bursting) return reply(res, 409, { error: 'a burst is already running' })
  const number = (name, fallback, max) => {
    const value = Math.floor(Number(url.searchParams.get(name) || fallback))
    return Number.isFinite(value) && value > 0 ? Math.min(value, max) : fallback
  }
  const size = Math.max(number('size', 1024, 100000), 32)
  const n = Math.min(number('n', 1000, 100000), Math.floor(MAX_BURST_BYTES / size))
  const batch = Math.max(1, Math.min(1000, Math.floor(BATCH_BYTES / (size + 100))))
  bursting = true
  const started = Date.now()
  let sent = 0
  try {
    while (sent < n && !stopping) {
      const count = Math.min(batch, n - sent)
      await send(count, size)
      sent += count
    }
    const ms = Date.now() - started
    reply(res, 200, { requested: n, sent, size, ms, messagesPerSecond: Math.round((sent * 1000) / Math.max(ms, 1)) })
  } catch (error) {
    reply(res, 502, { requested: n, sent, size, ms: Date.now() - started, error: String(error.message) })
  } finally {
    bursting = false
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://local')
  if (req.method === 'GET' && url.pathname === '/') return reply(res, 200, summary())
  if (req.method === 'GET' && url.pathname === '/stats') return reply(res, 200, snapshot())
  if (req.method === 'POST' && url.pathname === '/burst') return burst(url, res)
  return reply(res, 404, 'not found')
})

function shutdown() {
  if (stopping) return
  stopping = true
  server.close()
  const current = session
  const leave = current ? Promise.all([current.consumer.disconnect(), current.producer.disconnect()]) : null
  within(leave, 3000).then(() => process.exit(0))
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('unhandledRejection', (error) => fail('unhandled', error))

server.listen(PORT, '0.0.0.0', () => {
  log(`listening on ${PORT}, ${BROKER ? `broker=${BROKER} topic=${TOPIC}` : 'not configured'}`)
  if (!BROKER) return
  dataLoop()
  tickLoop()
  idleLoop()
})
setInterval(() => log(summary()), 30000)
