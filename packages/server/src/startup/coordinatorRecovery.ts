// Reserved for an unusable lock-owning session. The supervisor replaces the entire
// stack. No code in this process can re-open storage after losing its lock.
export const COORDINATOR_EXIT_CODE = 77

export function coordinatorRecovery(
    drain: () => Promise<void>,
    warn: (message: string) => void,
    exit: (code: number) => void = (code) => process.exit(code)
) {
    let started = false
    return () => {
        if (started) return
        started = true
        let ended = false
        const finish = () => {
            if (ended) return
            ended = true
            clearTimeout(deadline)
            exit(COORDINATOR_EXIT_CODE)
        }
        // Never let a disconnected driver, a long request or a stuck worker hold the process open.
        const deadline = setTimeout(finish, 10000)
        warn('Storage coordinator session lost. Storage is blocked. Stopping for a fresh process (exit 77).')
        // Let the failed connection finish its error callback and release before draining.
        void Promise.resolve().then(drain).then(finish, finish)
    }
}

// Only a replacement boot can retry an unavailable PostgreSQL primary. Invalid
// settings, missing tables, key mismatches and migration refusals remain fatal.
export function retryCoordinatorBoot(error: unknown, env = process.env): boolean {
    if (env.CUTTLELY_STORAGE_RECOVERY !== '1' || env.DATABASE_TYPE !== 'postgres') return false
    return transientPostgresError(error)
}

export function transientPostgresError(error: unknown): boolean {
    const err = error as { code?: string; errors?: unknown[] } | undefined
    if (Array.isArray(err?.errors) && err.errors.length) return err.errors.every(transientPostgresError)
    if (
        error instanceof Error &&
        /^(?:Connection terminated unexpectedly|Connection terminated due to connection timeout|timeout exceeded when trying to connect)$/i.test(
            error.message
        )
    )
        return true
    return /^(?:57P0[123]|08[0-9A-Z]{3}|53300|25006|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE)$/.test(
        err?.code || ''
    )
}

// The settings worker runs only fixed bootstrap queries with short deadlines.
// Do not generalize SQL cancellation to operator actions or migrations.
export function transientSettingsError(error: unknown): boolean {
    return (
        transientPostgresError(error) ||
        (error as { code?: string } | undefined)?.code === '57014' ||
        (error instanceof Error && error.message === 'Query read timeout')
    )
}
