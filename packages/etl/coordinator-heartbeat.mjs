import { performance } from 'node:perf_hooks'

export const COORDINATOR_HEARTBEAT_MS = 5 * 60 * 1000
export const COORDINATOR_HEARTBEAT_TIMEOUT_MS = 10 * 1000

// Heartbeats use the lock-owning session, never the ordinary pool. A busy session already
// carries traffic; skip it rather than placing a heartbeat behind a migration query.
export function coordinatorHeartbeat(
    member,
    { intervalMs = COORDINATOR_HEARTBEAT_MS, timeoutMs = COORDINATOR_HEARTBEAT_TIMEOUT_MS, onLost, now = () => performance.now() } = {}
) {
    const openedAt = now()
    let lastSuccess = null
    let pending = 0
    let timer
    let deadline
    let stopped = true
    let started = false
    let heartbeatPending = false
    let released = false
    let lost

    function stop() {
        stopped = true
        clearTimeout(timer)
        return heartbeatPending
    }

    function release(error) {
        stop()
        if (released) return
        released = true
        clearTimeout(deadline)
        return member.release(error || lost || (heartbeatPending ? new Error('The coordinator closed during a heartbeat.') : undefined))
    }

    function fail(error) {
        if (lost || released) return
        lost = error || Object.assign(new Error('The coordinator session was lost.'), { code: 'CONNECTION_LOST' })
        stop()
        onLost?.(lost)
        // Destroy a failed or timed-out session; never return it to the pool or queue
        // another heartbeat on it. The coordinator remains failed until host restart.
        Promise.resolve(release(lost)).catch(() => {})
    }

    async function execute(sql, params = [], options) {
        if (lost) throw lost
        if (released) throw new Error('The coordinator session is closed.')
        pending++
        try {
            const result = await member.execute(sql, params, options)
            lastSuccess = now()
            return result
        } finally {
            pending--
        }
    }

    function schedule() {
        if (stopped || released || lost) return
        timer = setTimeout(tick, intervalMs)
        timer.unref?.()
    }

    async function tick() {
        if (stopped || released || lost) return
        if (pending) return schedule()
        heartbeatPending = true
        try {
            await Promise.race([
                execute('SELECT 1', [], { timeoutMs }),
                new Promise((_, reject) => {
                    deadline = setTimeout(
                        () => reject(Object.assign(new Error('The coordinator heartbeat timed out.'), { code: 'ETIMEDOUT' })),
                        timeoutMs
                    )
                    deadline.unref?.()
                })
            ])
        } catch (error) {
            fail(error)
        } finally {
            clearTimeout(deadline)
            deadline = undefined
            heartbeatPending = false
            schedule()
        }
    }

    return {
        execute,
        release,
        stop,
        start() {
            if (started || released || lost) return
            started = true
            stopped = false
            member.onLost?.(fail)
            schedule()
        },
        diagnostics(error = lost) {
            const code = error?.code
            return {
                driverCode:
                    typeof code === 'string' && /^(?:[A-Z0-9]{5}|E[A-Z0-9_]{1,31}|CONNECTION_(?:ENDED|LOST))$/.test(code) ? code : null,
                connectionAgeMs: Math.max(0, Math.floor(now() - openedAt)),
                lastSuccessfulQueryAgeMs: lastSuccess === null ? null : Math.max(0, Math.floor(now() - lastSuccess)),
                ...(Number.isSafeInteger(member.backendPid) && member.backendPid > 0 ? { backendPid: member.backendPid } : {})
            }
        }
    }
}
