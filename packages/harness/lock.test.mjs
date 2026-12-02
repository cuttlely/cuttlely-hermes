import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-lock-'))
process.env.CUTTLELY_DATA_DIR = dir
const { acquireTurn, releaseTurn, renewTurn, database, closeQueueDb, startTurnRenewal, BUSY_MESSAGE } = await import('./lock.mjs')
after(() => {
    closeQueueDb()
    fs.rmSync(dir, { recursive: true, force: true })
})
const lease = (held) => database().prepare('SELECT expires_at FROM turns WHERE session_key = ?').get(held.key)?.expires_at

test('renewal extends only its owner, reads the live TTL, and ignores released rows', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 })
    t.after(() => delete process.env.CUTTLELY_HARNESS_LOCK_MS)
    process.env.CUTTLELY_HARNESS_LOCK_MS = '300'
    const held = acquireTurn('lease', 'owner')
    const original = lease(held)
    t.mock.timers.tick(100)
    renewTurn({ ...held, owner: 'other' })
    assert.equal(lease(held), original)
    process.env.CUTTLELY_HARNESS_LOCK_MS = '600'
    renewTurn(held)
    assert.equal(lease(held), Date.now() + 600)
    releaseTurn(held)
    renewTurn(held)
    assert.equal(lease(held), undefined)
})

test('a short live lease renews and follows changes to and from never expires', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1800000000000 })
    t.after(() => delete process.env.CUTTLELY_HARNESS_LOCK_MS)
    process.env.CUTTLELY_HARNESS_LOCK_MS = '1000'
    const held = acquireTurn('lease', 'live-change')
    const stop = startTurnRenewal(held)
    try {
        t.mock.timers.tick(333)
        assert.equal(lease(held), Date.now() + 1000)
        process.env.CUTTLELY_HARNESS_LOCK_MS = '0'
        t.mock.timers.tick(333)
        assert.equal(lease(held), Number.MAX_SAFE_INTEGER)
        assert.throws(() => acquireTurn('lease', 'live-change'), { code: 'busy' })
        process.env.CUTTLELY_HARNESS_LOCK_MS = '4000'
        t.mock.timers.tick(1000)
        assert.equal(lease(held), Date.now() + 4000)
    } finally {
        stop()
        releaseTurn(held)
    }
})

test('a zero TTL never expires and renewal makes no write', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 })
    t.after(() => delete process.env.CUTTLELY_HARNESS_LOCK_MS)
    process.env.CUTTLELY_HARNESS_LOCK_MS = '0'
    const held = acquireTurn('lease', 'unlimited')
    const original = lease(held)
    t.mock.timers.tick(86400000)
    renewTurn(held)
    assert.equal(lease(held), original)
    assert.throws(() => acquireTurn('lease', 'unlimited'), { code: 'busy' })
    releaseTurn(held)
})

for (const exit of ['abort', 'deadline', 'stop']) {
    test(`renewal stops on ${exit} even when the work has not settled`, (t) => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1800000000000 })
        t.mock.method(performance, 'now', () => Date.now())
        process.env.CUTTLELY_HARNESS_LOCK_MS = '3000'
        t.after(() => delete process.env.CUTTLELY_HARNESS_LOCK_MS)
        const held = acquireTurn('lease', exit)
        const controller = new AbortController()
        const stop = startTurnRenewal(held, { signal: controller.signal, deadlineMs: exit === 'deadline' ? 1500 : 0 })
        t.mock.timers.tick(1000)
        assert.equal(lease(held), Date.now() + 3000)
        if (exit === 'abort') controller.abort()
        else if (exit === 'stop') stop()
        else t.mock.timers.tick(500)
        const expiry = lease(held)
        t.mock.timers.tick(10000)
        assert.equal(lease(held), expiry)
        const next = acquireTurn('lease', exit)
        // Finally from an obsolete holder cannot release the replacement.
        releaseTurn(held)
        assert.notEqual(lease(next), undefined)
        releaseTurn(next)
        stop()
    })
}

function child(t, mode, chat, clock) {
    const process = fork(new URL('./fixtures/lock-holder.mjs', import.meta.url), [mode, chat, String(clock)], {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    })
    const messages = []
    const waiters = []
    let stderr = ''
    process.stderr.on('data', (data) => (stderr += data))
    process.on('message', (message) => {
        if (waiters.length) waiters.shift()(message)
        else messages.push(message)
    })
    const exited = once(process, 'exit')
    t.after(async () => {
        if (process.exitCode === null && process.signalCode === null) process.kill('SIGKILL')
        await exited
    })
    return {
        process,
        exited,
        next: () => {
            if (messages.length) return Promise.resolve(messages.shift())
            return Promise.race([
                new Promise((resolve) => waiters.push(resolve)),
                exited.then(() => {
                    throw new Error(`Lease fixture exited: ${stderr}`)
                })
            ])
        }
    }
}

for (const restart of [false, true]) {
    test(
        `SIGKILL releases a renewed lease within one lease for ${restart ? 'a fresh process' : 'the existing process'}`,
        { timeout: 10000 },
        async (t) => {
            const ttl = 1500
            process.env.CUTTLELY_HARNESS_LOCK_MS = String(ttl)
            t.after(() => delete process.env.CUTTLELY_HARNESS_LOCK_MS)
            const chat = `kill-${restart}`
            let clock = 1800000000000
            t.mock.method(Date, 'now', () => clock)
            const holder = child(t, 'hold', chat, clock)
            const initial = await holder.next()
            assert.equal(initial.type, 'held')
            assert.equal(initial.expires_at, clock + ttl)
            // Let the real renewal timer write this known instant. Later heartbeats cannot move the clock.
            clock += ttl / 3
            holder.process.send(clock)
            const renewed = await holder.next()
            assert.equal(renewed.type, 'renewed')
            assert.equal(renewed.owner, initial.owner)
            assert.equal(renewed.session_key, initial.session_key)
            assert.equal(renewed.expires_at, clock + ttl)
            holder.process.kill('SIGKILL')
            assert.deepEqual(await holder.exited, [null, 'SIGKILL'])
            const obsolete = { key: renewed.session_key, owner: renewed.owner }
            const row = () => database().prepare('SELECT owner, expires_at FROM turns WHERE session_key = ?').get(obsolete.key)
            assert.equal(row().owner, obsolete.owner)
            assert.equal(row().expires_at, renewed.expires_at)
            let fresh
            if (restart) {
                fresh = child(t, 'acquire', chat, clock)
                const opened = await fresh.next()
                assert.equal(opened.type, 'opened')
                assert.deepEqual(
                    opened.rows.find((item) => item.session_key === obsolete.key),
                    {
                        session_key: obsolete.key,
                        owner: obsolete.owner,
                        expires_at: renewed.expires_at
                    }
                )
            }
            async function attempt(at) {
                clock = at
                if (fresh) {
                    fresh.process.send(at)
                    return fresh.next()
                }
                try {
                    return { held: acquireTurn('crash-lease', chat) }
                } catch (error) {
                    return { code: error.code, message: error.message }
                }
            }
            // Probe the stored deadline itself, independently of when the OS next schedules the contender.
            assert.deepEqual(await attempt(renewed.expires_at - 1), { code: 'busy', message: BUSY_MESSAGE })
            const { held } = await attempt(renewed.expires_at)
            assert.equal(held.key, obsolete.key)
            assert.notEqual(held.owner, obsolete.owner)
            assert.equal(row().owner, held.owner)
            clock++
            renewTurn(obsolete)
            releaseTurn(obsolete)
            assert.equal(row().owner, held.owner)
            assert.equal(row().expires_at, renewed.expires_at + ttl)
            releaseTurn(held)
            assert.equal(row(), undefined)
        }
    )
}
