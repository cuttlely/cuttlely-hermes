import { coordinatorRecovery, retryCoordinatorBoot } from './coordinatorRecovery'

afterEach(() => {
    jest.useRealTimers()
})

test('loss drains once and forces a replacement if teardown stalls', async () => {
    jest.useFakeTimers()
    const drain = jest.fn(() => new Promise<void>(() => {}))
    const exit = jest.fn()
    const lost = coordinatorRecovery(drain, jest.fn(), exit)
    lost()
    lost()
    await Promise.resolve()
    expect(drain).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()
    jest.advanceTimersByTime(10000)
    expect(exit).toHaveBeenCalledWith(77)
    expect(exit).toHaveBeenCalledTimes(1)
})

test('clean and failed drains both request a fresh process immediately', async () => {
    for (const drain of [
        async () => {},
        async () => {
            throw new Error('offline')
        }
    ]) {
        const exit = jest.fn()
        coordinatorRecovery(drain, jest.fn(), exit)()
        await new Promise((resolve) => setImmediate(resolve))
        expect(exit).toHaveBeenCalledWith(77)
        expect(exit).toHaveBeenCalledTimes(1)
    }
})

test('only transient failures on a PostgreSQL replacement can retry', () => {
    const env = { DATABASE_TYPE: 'postgres', CUTTLELY_STORAGE_RECOVERY: '1' }
    for (const code of ['57P01', '57P03', '08006', 'ECONNREFUSED', 'ETIMEDOUT']) {
        expect(retryCoordinatorBoot({ code }, env)).toBe(true)
        expect(retryCoordinatorBoot({ code }, { DATABASE_TYPE: 'postgres' })).toBe(false)
        expect(retryCoordinatorBoot({ code }, { ...env, DATABASE_TYPE: 'sqlite' })).toBe(false)
    }
    expect(retryCoordinatorBoot({ errors: [{ code: 'ECONNRESET' }, { code: 'ECONNREFUSED' }] }, env)).toBe(true)
    for (const code of ['28P01', 'STORAGE_START_FAILED', '42P01', '3D000', undefined]) {
        expect(retryCoordinatorBoot({ code }, env)).toBe(false)
    }
})
