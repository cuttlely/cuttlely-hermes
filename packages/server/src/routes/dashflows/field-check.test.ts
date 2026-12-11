import express from 'express'
import request from 'supertest'
import { setTeamPermissionLookup } from '../../identity/rbac'
import errorHandlerMiddleware from '../../middlewares/errors'

jest.mock('../../utils/logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }))

class DashFlowError extends Error {
    status: number
    problems?: Array<{ cardId: string; field: string; code: string; message: string }>
    constructor(message: string, status = 400) {
        super(message)
        this.status = status
    }
}
const harnessApi = {
    getHarness: jest.fn(async (_name?: string, _workspace?: string) => ({ name: 'synthetic-contract' })),
    saved: jest.fn(async (_id?: string | null, _workspace?: string, _userId?: string, _definition?: unknown, _revision?: number) => ({
        id: 'dash-1',
        revision: 1
    })),
    screenDashboardSave: jest.fn((_definition?: unknown, _record?: unknown) => undefined)
}

jest.mock('../../services/harnesses', () => ({
    __esModule: true,
    default: {
        getHarness: (name: string, workspace: string) => harnessApi.getHarness(name, workspace)
    },
    loadHarness: async (file: string) => {
        if (file !== 'dashflows.mjs') throw new Error(`unexpected harness module ${file}`)
        return {
            DashFlowError,
            validateDefinition: (definition: unknown) => definition,
            screenDashboardSave: (definition: unknown, record: unknown) => harnessApi.screenDashboardSave(definition, record),
            dashStore: () => ({
                save: (id: string | null, workspace: string, userId: string, definition: unknown, revision?: number) =>
                    harnessApi.saved(id, workspace, userId, definition, revision)
            })
        }
    }
}))

import router from '.'

const problem = {
    cardId: 'card-1',
    field: 'valueField',
    code: 'value_field_type',
    message: 'Card "Regional amount" value field "region" must be a numeric column (numeric, int2, int4, int8, float4 or float8).'
}
const definition = {
    title: 'Synthetic source dashboard',
    harness: 'synthetic-contract',
    intervalSeconds: 0,
    cards: [{ id: 'card-1', title: 'Regional amount' }]
}

function app() {
    const server = express()
    server.use(express.json())
    server.use((req, _res, next) => {
        req.user = { id: 'editor', activeWorkspaceId: 'team-a', activeOrganizationId: 'org' } as Express.User
        next()
    })
    server.use('/dashflows', router)
    server.use(errorHandlerMiddleware)
    return server
}

const previousDashFlows = process.env.CUTTLELY_DASH_FLOWS
beforeEach(() => {
    jest.clearAllMocks()
    process.env.CUTTLELY_DASH_FLOWS = 'true'
    harnessApi.getHarness.mockResolvedValue({ name: 'synthetic-contract' })
    harnessApi.saved.mockResolvedValue({ id: 'dash-1', revision: 1 })
    harnessApi.screenDashboardSave.mockReset()
    setTeamPermissionLookup({
        accessFor: async () => ({ owner: false, permissions: ['chatflows:view', 'chatflows:update'] })
    })
})
afterEach(() => setTeamPermissionLookup(null))
afterAll(() => {
    if (previousDashFlows === undefined) delete process.env.CUTTLELY_DASH_FLOWS
    else process.env.CUTTLELY_DASH_FLOWS = previousDashFlows
})

it('saves a dashboard the field check accepts', async () => {
    const res = await request(app()).post('/dashflows').send({ definition })
    expect(res.status).toBe(200)
    expect(res.body.id).toBe('dash-1')
    expect(harnessApi.screenDashboardSave).toHaveBeenCalledWith(definition, { name: 'synthetic-contract' })
    expect(harnessApi.saved).toHaveBeenCalledTimes(1)
})

it('returns 422 with the problem list and 409 without one', async () => {
    harnessApi.screenDashboardSave.mockImplementation(() => {
        throw Object.assign(
            new DashFlowError(`${problem.message} Card "Second card" parameter "month" must be a date (YYYY-MM-DD).`, 422),
            {
                problems: [
                    problem,
                    {
                        ...problem,
                        cardId: 'card-2',
                        field: 'params.month',
                        code: 'param_type',
                        message: 'Card "Second card" parameter "month" must be a date (YYYY-MM-DD).'
                    }
                ]
            }
        )
    })
    const invalid = await request(app()).post('/dashflows').send({ definition })
    expect(invalid.status).toBe(422)
    expect(invalid.body.success).toBe(false)
    expect(invalid.body.problems.map((item: { cardId: string; code: string }) => `${item.cardId}:${item.code}`)).toEqual([
        'card-1:value_field_type',
        'card-2:param_type'
    ])
    expect(invalid.body.message).toMatch(/Regional amount/)
    expect(JSON.stringify(invalid.body)).not.toContain('SELECT')

    harnessApi.screenDashboardSave.mockImplementation(() => {
        throw new DashFlowError('The tested source changed. Select it again.', 409)
    })
    const stale = await request(app()).put('/dashflows/dash-1').send({ definition, revision: 1 })
    expect(stale.status).toBe(409)
    expect(stale.body.message).toMatch(/tested source changed/)
    expect(stale.body.problems).toBeUndefined()
    expect(harnessApi.saved).not.toHaveBeenCalled()
})
