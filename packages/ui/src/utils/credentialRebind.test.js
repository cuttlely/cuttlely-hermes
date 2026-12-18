import fs from 'node:fs'
import path from 'node:path'
import { CREDENTIAL_INPUT } from './canvasSave'
import { generateExportFlowData } from './genericHelper'
import { flowNeedsCredentialList } from './credentialMarks'
import { exportData } from './exportImport'
import {
    credentialRebindError,
    credentialsForExport,
    exportErrorMessage,
    exportFailureMessage,
    guardCredentialExport,
    rebindCredentialBundle,
    rebindFlowCredentials,
    runCredentialExport
} from './credentialRebind'

const SOURCE_ID = 'cred-source-should-not-travel'
const DEST_ID = 'cred-dest-already-here'
const POSTGRES_SOURCE = 'pg-source-should-not-travel'
const POSTGRES_DEST = 'pg-dest-already-here'

const credentials = [
    { id: SOURCE_ID, name: 'Bakery model', credentialName: 'openAIApi' },
    { id: POSTGRES_SOURCE, name: 'Bakery warehouse', credentialName: 'PostgresUrl' }
]

// A direction to alter a credential's name, including one that avoids the word rename.
const NAME_CHANGE_DIRECTION =
    /\b(rename\w*|re-name\w*|different name|change (?:the |their |its |a |each )?name|new name|another name|unique name|name them|names so)\b/i

function expectNoCredentialNameChange(text) {
    expect(text).toMatch(/keep exactly one/i)
    expect(text).not.toMatch(NAME_CHANGE_DIRECTION)
}

function flow() {
    return {
        nodes: [
            {
                id: 'chatOpenAI_0',
                data: {
                    id: 'chatOpenAI_0',
                    label: 'OpenAI',
                    name: 'chatOpenAI',
                    type: 'ChatOpenAI',
                    credential: SOURCE_ID,
                    inputParams: [
                        { name: 'modelName', type: 'asyncOptions' },
                        { name: 'apiKey', type: 'password' }
                    ],
                    inputAnchors: [],
                    inputs: {
                        modelName: 'gpt-5.6-luna',
                        apiKey: 'not-a-real-password',
                        FLOWISE_CREDENTIAL_ID: SOURCE_ID
                    },
                    outputAnchors: [],
                    outputs: {},
                    selected: false
                }
            },
            {
                id: 'postgreSQLMCP_0',
                data: {
                    id: 'postgreSQLMCP_0',
                    label: 'PostgreSQL MCP',
                    name: 'postgreSQLMCP',
                    type: 'PostgreSQL MCP Tool',
                    credential: POSTGRES_SOURCE,
                    inputParams: [
                        { name: 'mcpActions', type: 'asyncMultiOptions' },
                        { name: 'analystRules', type: 'string' },
                        { name: 'password', type: 'password' }
                    ],
                    inputAnchors: [],
                    inputs: {
                        mcpActions: '["query"]',
                        analystRules: 'Use monthly_sales.',
                        password: 'db-password-must-not-travel'
                    },
                    outputAnchors: [],
                    outputs: {},
                    selected: false
                }
            }
        ],
        edges: [{ id: 'e1' }]
    }
}

describe('credential export and import', () => {
    it('keeps QUERY and other non-secret inputs, and names credentials without ids or secrets', () => {
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(flow())), ['chatOpenAI', 'postgreSQLMCP'], credentials)
        const text = JSON.stringify(exported)
        expect(exported.nodes[1].data.inputs.mcpActions).toBe('["query"]')
        expect(exported.nodes[1].data.inputs.analystRules).toBe('Use monthly_sales.')
        expect(exported.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
        expect(exported.nodes[0].data.inputs.apiKey).toBeUndefined()
        expect(exported.nodes[1].data.inputs.password).toBeUndefined()
        expect(text).not.toContain(SOURCE_ID)
        expect(text).not.toContain(POSTGRES_SOURCE)
        expect(text).not.toContain('FLOWISE_CREDENTIAL_ID')
        expect(text).not.toContain('not-a-real-password')
        expect(text).not.toContain('db-password-must-not-travel')
        expect(exported.nodes[0].data.credential).toEqual({ $credential: { name: 'Bakery model', credentialName: 'openAIApi' } })
        expect(exported.nodes[1].data.credential).toEqual({ $credential: { name: 'Bakery warehouse', credentialName: 'PostgresUrl' } })
    })

    it('rebinds a credential that already exists on the destination by name and type', () => {
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(flow())), ['chatOpenAI', 'postgreSQLMCP'], credentials)
        const destination = [
            { id: DEST_ID, name: 'Bakery model', credentialName: 'openAIApi' },
            { id: POSTGRES_DEST, name: 'Bakery warehouse', credentialName: 'PostgresUrl' }
        ]
        const rebound = rebindFlowCredentials(exported, destination)
        expect(credentialRebindError(rebound)).toBe('')
        expect(rebound.flow.nodes[0].data.credential).toBe(DEST_ID)
        expect(rebound.flow.nodes[0].data.inputs.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(rebound.flow.nodes[1].data.credential).toBe(POSTGRES_DEST)
        expect(rebound.flow.nodes[1].data.inputs.mcpActions).toBe('["query"]')
        expect(JSON.stringify(rebound.flow)).not.toContain(SOURCE_ID)
    })

    it('stops when the destination has no matching credential, and does not invent one', () => {
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(flow())), ['chatOpenAI', 'postgreSQLMCP'], credentials)
        const rebound = rebindFlowCredentials(exported, [{ id: DEST_ID, name: 'Bakery model', credentialName: 'openAIApi' }])
        expect(rebound.flow.nodes[1].data.credential).toBe('')
        expect(credentialRebindError(rebound)).toContain('Bakery warehouse')
        expect(credentialRebindError(rebound)).toContain('did not create one')
        expect(JSON.stringify(rebound.flow)).not.toContain('postgres://')
    })

    it('stops when more than one destination credential has that name and type', () => {
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(flow())), ['chatOpenAI', 'postgreSQLMCP'], credentials)
        const rebound = rebindFlowCredentials(exported, [
            { id: 'a', name: 'Bakery model', credentialName: 'openAIApi' },
            { id: 'b', name: 'Bakery model', credentialName: 'openAIApi' },
            { id: POSTGRES_DEST, name: 'Bakery warehouse', credentialName: 'PostgresUrl' }
        ])
        expect(rebound.flow.nodes[0].data.credential).toBe('')
        const message = credentialRebindError(rebound)
        expect(message).toContain('2 credentials named "Bakery model"')
        expectNoCredentialNameChange(message)
        const guide = fs.readFileSync(path.resolve(__dirname, '../../../../docs/how-to/harnesses.md'), 'utf8')
        const guidance = guide.split('\n').find((line) => line.includes('more than one credential has that name and type'))
        expectNoCredentialNameChange(guidance)
        const source = fs.readFileSync(path.resolve(__dirname, './credentialRebind.js'), 'utf8')
        const copy = source.slice(source.indexOf('credentials named'))
        expectNoCredentialNameChange(copy.slice(0, copy.indexOf('`')))
    })

    it('leaves an unresolved credential id empty and keeps that id out of the export', () => {
        const bundle = {
            AgentFlow: [],
            AgentFlowV2: [],
            AssistantFlow: [],
            AssistantCustom: [],
            AssistantOpenAI: [],
            AssistantAzure: [],
            ChatFlow: [{ id: 'flow-1', name: 'bakery', type: 'CHATFLOW', flowData: JSON.stringify(flow()) }],
            ChatMessage: [],
            ChatMessageFeedback: [],
            CustomTemplate: [],
            DocumentStore: [],
            DocumentStoreFileChunk: [],
            Execution: [],
            Tool: [],
            Variable: []
        }
        const saved = runCredentialExport(() => exportData(bundle, ['chatOpenAI', 'postgreSQLMCP'], []))
        expect(saved.count).toBe(2)
        expect(saved.notice).toBe('2 credentials were left empty. Pick them again after import.')
        const canvas = JSON.parse(saved.result.ChatFlow[0].flowData)
        expect(canvas.nodes[0].data.credential).toBe('')
        expect(canvas.nodes[1].data.credential).toBe('')
        const text = JSON.stringify(saved.result)
        expect(text).not.toContain(SOURCE_ID)
        expect(text).not.toContain(POSTGRES_SOURCE)
        expect(text).not.toContain(CREDENTIAL_INPUT)
        expect(text).not.toContain('not-a-real-password')
        expect(text).not.toContain('db-password-must-not-travel')
        expect(canvas.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
        expect(canvas.nodes[1].data.inputs.mcpActions).toBe('["query"]')
    })

    it('drops an unresolved credential id key and keeps an empty credential slot', () => {
        const missing = 'missing-credential-id'
        const saved = {
            nodes: [
                {
                    id: 'chatOpenAI_0',
                    data: {
                        id: 'chatOpenAI_0',
                        label: 'Model',
                        name: 'chatOpenAI',
                        type: 'ChatOpenAI',
                        credential: '',
                        inputParams: [{ name: 'modelName', type: 'string' }],
                        inputAnchors: [],
                        inputs: { modelName: 'gpt-5.6-luna', [CREDENTIAL_INPUT]: missing },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = runCredentialExport(() =>
            generateExportFlowData(saved, ['chatOpenAI'], [{ id: 'other', name: 'Other', credentialName: 'openAIApi' }])
        )
        expect(exported.result.nodes[0].data.credential).toBe('')
        expect(exported.result.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
        expect(Object.prototype.hasOwnProperty.call(exported.result.nodes[0].data.inputs, CREDENTIAL_INPUT)).toBe(false)
        const text = JSON.stringify(exported.result)
        expect(text).not.toContain(missing)
        expect(text).not.toContain(CREDENTIAL_INPUT)
        expect(exported.count).toBe(1)
        expect(exported.notice).toBe('1 credential was left empty. Pick it again after import.')

        const nested = {
            nodes: [
                {
                    id: 'agentAgentflow_0',
                    data: {
                        id: 'agentAgentflow_0',
                        label: 'Agent',
                        name: 'agentAgentflow',
                        type: 'Agent',
                        inputParams: [{ name: 'agentModelConfig', type: 'json' }],
                        inputAnchors: [],
                        inputs: {
                            agentModelConfig: { credential: '', modelName: 'gpt-5.6-luna', [CREDENTIAL_INPUT]: missing }
                        },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const nestedExport = runCredentialExport(() => generateExportFlowData(nested, ['agentAgentflow'], []))
        expect(nestedExport.result.nodes[0].data.inputs.agentModelConfig.credential).toBe('')
        expect(nestedExport.result.nodes[0].data.inputs.agentModelConfig.modelName).toBe('gpt-5.6-luna')
        const nestedText = JSON.stringify(nestedExport.result)
        expect(nestedText).not.toContain(missing)
        expect(nestedText).not.toContain(CREDENTIAL_INPUT)
        expect(nestedExport.count).toBe(1)
        expect(nestedExport.notice).toBe('1 credential was left empty. Pick it again after import.')
    })

    it('writes an empty credential when only the legacy id is unresolved, at the top level and nested', () => {
        const missingTop = 'missing-top-level-id'
        const missingNested = 'missing-nested-id'
        const saved = {
            nodes: [
                {
                    id: 'chatOpenAI_0',
                    data: {
                        id: 'chatOpenAI_0',
                        label: 'Model',
                        name: 'chatOpenAI',
                        type: 'ChatOpenAI',
                        inputParams: [{ name: 'modelName', type: 'string' }],
                        inputAnchors: [],
                        inputs: { modelName: 'gpt-5.6-luna', [CREDENTIAL_INPUT]: missingTop },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                },
                {
                    id: 'agentAgentflow_0',
                    data: {
                        id: 'agentAgentflow_0',
                        label: 'Agent',
                        name: 'agentAgentflow',
                        type: 'Agent',
                        inputParams: [{ name: 'agentModelConfig', type: 'json' }],
                        inputAnchors: [],
                        inputs: {
                            agentModelConfig: { modelName: 'gpt-5.6-luna', [CREDENTIAL_INPUT]: missingNested }
                        },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = runCredentialExport(() =>
            generateExportFlowData(saved, ['chatOpenAI', 'agentAgentflow'], [{ id: 'other', name: 'Other', credentialName: 'openAIApi' }])
        )
        const topInputs = exported.result.nodes[0].data.inputs
        const nestedConfig = exported.result.nodes[1].data.inputs.agentModelConfig
        expect(Object.prototype.hasOwnProperty.call(topInputs, 'credential')).toBe(true)
        expect(topInputs.credential).toBe('')
        expect(topInputs.modelName).toBe('gpt-5.6-luna')
        expect(Object.prototype.hasOwnProperty.call(topInputs, CREDENTIAL_INPUT)).toBe(false)
        expect(Object.prototype.hasOwnProperty.call(nestedConfig, 'credential')).toBe(true)
        expect(nestedConfig.credential).toBe('')
        expect(nestedConfig.modelName).toBe('gpt-5.6-luna')
        expect(Object.prototype.hasOwnProperty.call(nestedConfig, CREDENTIAL_INPUT)).toBe(false)
        const text = JSON.stringify(exported.result)
        expect(text).not.toContain(missingTop)
        expect(text).not.toContain(missingNested)
        expect(text).not.toContain(CREDENTIAL_INPUT)
        expect(exported.count).toBe(2)
        expect(exported.notice).toBe('2 credentials were left empty. Pick them again after import.')
    })

    it('counts once when the credential and the legacy id are both unresolved', () => {
        const missing = 'missing-both-keys'
        const node = {
            nodes: [
                {
                    id: 'chatOpenAI_0',
                    data: {
                        id: 'chatOpenAI_0',
                        label: 'Model',
                        name: 'chatOpenAI',
                        type: 'ChatOpenAI',
                        credential: missing,
                        inputParams: [{ name: 'modelName', type: 'string' }],
                        inputAnchors: [],
                        inputs: { modelName: 'gpt-5.6-luna', [CREDENTIAL_INPUT]: missing },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = runCredentialExport(() => generateExportFlowData(node, ['chatOpenAI'], []))
        expect(exported.result.nodes[0].data.credential).toBe('')
        expect(exported.result.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
        expect(Object.prototype.hasOwnProperty.call(exported.result.nodes[0].data.inputs, CREDENTIAL_INPUT)).toBe(false)
        expect(JSON.stringify(exported.result)).not.toContain(missing)
        expect(JSON.stringify(exported.result)).not.toContain(CREDENTIAL_INPUT)
        expect(exported.count).toBe(1)
        expect(exported.notice).toBe('1 credential was left empty. Pick it again after import.')

        const nested = {
            nodes: [
                {
                    id: 'agentAgentflow_0',
                    data: {
                        id: 'agentAgentflow_0',
                        label: 'Agent',
                        name: 'agentAgentflow',
                        type: 'Agent',
                        inputParams: [{ name: 'agentModelConfig', type: 'json' }],
                        inputAnchors: [],
                        inputs: {
                            agentModelConfig: {
                                credential: missing,
                                modelName: 'gpt-5.6-luna',
                                [CREDENTIAL_INPUT]: missing
                            }
                        },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const nestedExport = runCredentialExport(() => generateExportFlowData(nested, ['agentAgentflow'], []))
        expect(nestedExport.result.nodes[0].data.inputs.agentModelConfig.credential).toBe('')
        expect(nestedExport.result.nodes[0].data.inputs.agentModelConfig.modelName).toBe('gpt-5.6-luna')
        expect(Object.prototype.hasOwnProperty.call(nestedExport.result.nodes[0].data.inputs.agentModelConfig, CREDENTIAL_INPUT)).toBe(
            false
        )
        const text = JSON.stringify(nestedExport.result)
        expect(text).not.toContain(missing)
        expect(text).not.toContain(CREDENTIAL_INPUT)
        expect(nestedExport.count).toBe(1)
        expect(nestedExport.notice).toBe('1 credential was left empty. Pick it again after import.')
    })

    it('keeps a resolved legacy id as a name and type', () => {
        const mark = { $credential: { name: 'Bakery model', credentialName: 'openAIApi' } }
        const saved = {
            nodes: [
                {
                    id: 'chatOpenAI_0',
                    data: {
                        id: 'chatOpenAI_0',
                        label: 'Model',
                        name: 'chatOpenAI',
                        type: 'ChatOpenAI',
                        inputParams: [{ name: 'modelName', type: 'string' }],
                        inputAnchors: [],
                        inputs: { modelName: 'gpt-5.6-luna', [CREDENTIAL_INPUT]: SOURCE_ID },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                },
                {
                    id: 'agentAgentflow_0',
                    data: {
                        id: 'agentAgentflow_0',
                        label: 'Agent',
                        name: 'agentAgentflow',
                        type: 'Agent',
                        inputParams: [{ name: 'agentModelConfig', type: 'json' }],
                        inputAnchors: [],
                        inputs: {
                            agentModelConfig: { modelName: 'gpt-5.6-luna', [CREDENTIAL_INPUT]: SOURCE_ID }
                        },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = runCredentialExport(() => generateExportFlowData(saved, ['chatOpenAI', 'agentAgentflow'], credentials))
        expect(exported.result.nodes[0].data.inputs.credential).toEqual(mark)
        expect(exported.result.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
        expect(Object.prototype.hasOwnProperty.call(exported.result.nodes[0].data, 'credential')).toBe(false)
        expect(exported.result.nodes[1].data.inputs.agentModelConfig.credential).toEqual(mark)
        expect(exported.result.nodes[1].data.inputs.agentModelConfig.modelName).toBe('gpt-5.6-luna')
        const text = JSON.stringify(exported.result)
        expect(text).not.toContain(SOURCE_ID)
        expect(text).not.toContain(CREDENTIAL_INPUT)
        expect(exported.count).toBe(0)
        expect(exported.notice).toBe('')
    })

    it('exports a resolved credential and leaves an unresolved one empty', () => {
        const saved = JSON.parse(JSON.stringify(flow()))
        saved.nodes[1].data.credential = 'missing-on-this-server'
        const exported = runCredentialExport(() => generateExportFlowData(saved, ['chatOpenAI', 'postgreSQLMCP'], credentials))
        expect(exported.result.nodes[0].data.credential).toEqual({
            $credential: { name: 'Bakery model', credentialName: 'openAIApi' }
        })
        expect(exported.result.nodes[1].data.credential).toBe('')
        expect(exported.result.nodes[1].data.inputs.mcpActions).toBe('["query"]')
        const text = JSON.stringify(exported.result)
        expect(text).not.toContain(SOURCE_ID)
        expect(text).not.toContain(POSTGRES_SOURCE)
        expect(text).not.toContain('missing-on-this-server')
        expect(exported.count).toBe(1)
        expect(exported.notice).toBe('1 credential was left empty. Pick it again after import.')
    })

    it('keeps a resolved credential id and does not show an empty-slot notice', () => {
        const exported = runCredentialExport(() =>
            generateExportFlowData(JSON.parse(JSON.stringify(flow())), ['chatOpenAI', 'postgreSQLMCP'], credentials)
        )
        expect(exported.count).toBe(0)
        expect(exported.notice).toBe('')
        expect(exported.result.nodes[0].data.credential).toEqual({
            $credential: { name: 'Bakery model', credentialName: 'openAIApi' }
        })
        expect(exported.result.nodes[1].data.credential).toEqual({
            $credential: { name: 'Bakery warehouse', credentialName: 'PostgresUrl' }
        })
        expect(JSON.stringify(exported.result)).not.toContain(SOURCE_ID)
        expect(JSON.stringify(exported.result)).not.toContain(POSTGRES_SOURCE)
    })

    it('passes an existing credential mark through unchanged', () => {
        const mark = { $credential: { name: 'Bakery model', credentialName: 'openAIApi' } }
        const saved = {
            nodes: [
                {
                    id: 'chatOpenAI_0',
                    data: {
                        id: 'chatOpenAI_0',
                        label: 'Model',
                        name: 'chatOpenAI',
                        type: 'ChatOpenAI',
                        credential: mark,
                        inputParams: [{ name: 'modelName', type: 'string' }],
                        inputAnchors: [],
                        inputs: { modelName: 'gpt-5.6-luna' },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = runCredentialExport(() => generateExportFlowData(JSON.parse(JSON.stringify(saved)), ['chatOpenAI'], []))
        expect(exported.result.nodes[0].data.credential).toEqual(mark)
        expect(exported.result.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
        expect(exported.count).toBe(0)
        expect(exported.notice).toBe('')
    })

    it('treats a credential row with a blank name or type as missing', () => {
        const exported = runCredentialExport(() =>
            generateExportFlowData(
                JSON.parse(JSON.stringify(flow())),
                ['chatOpenAI', 'postgreSQLMCP'],
                [
                    { id: SOURCE_ID, name: '   ', credentialName: 'openAIApi' },
                    { id: POSTGRES_SOURCE, name: 'Bakery warehouse', credentialName: ' ' }
                ]
            )
        )
        expect(exported.result.nodes[0].data.credential).toBe('')
        expect(exported.result.nodes[1].data.credential).toBe('')
        const text = JSON.stringify(exported.result)
        expect(text).not.toContain(SOURCE_ID)
        expect(text).not.toContain(POSTGRES_SOURCE)
        expect(exported.count).toBe(2)
        expect(exported.notice).toBe('2 credentials were left empty. Pick them again after import.')
    })

    it('refuses the export when the credential list does not load', async () => {
        let produced = false
        await expect(
            guardCredentialExport(
                true,
                () => {
                    produced = true
                    return { nodes: [], edges: [] }
                },
                async () => {
                    throw new Error('denied')
                }
            )
        ).rejects.toThrow('The credential list did not load.')
        expect(produced).toBe(false)
        expect(exportErrorMessage(new Error('The credential list did not load.'))).toBe(exportFailureMessage())

        produced = false
        await expect(
            guardCredentialExport(
                true,
                () => {
                    produced = true
                    return { nodes: [], edges: [] }
                },
                async () => ({ data: { denied: true } })
            )
        ).rejects.toThrow('The credential list did not load.')
        expect(produced).toBe(false)
        await expect(credentialsForExport(async () => ({ data: null }))).rejects.toThrow('The credential list did not load.')
    })

    it('asks for another export when a credential mark has no name', () => {
        const unnamed = {
            nodes: [{ data: { credential: { $credential: null }, inputs: { modelName: 'gpt-5.6-luna' } } }],
            edges: []
        }
        const rebound = rebindFlowCredentials(unnamed, credentials)
        expect(credentialRebindError(rebound)).toContain('Export it again')
    })

    it('matches a credential whose stored name has surrounding spaces', () => {
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(flow())), ['chatOpenAI', 'postgreSQLMCP'], credentials)
        const rebound = rebindFlowCredentials(exported, [
            { id: DEST_ID, name: ' Bakery model ', credentialName: ' openAIApi ' },
            { id: POSTGRES_DEST, name: 'Bakery warehouse', credentialName: 'PostgresUrl' }
        ])
        expect(credentialRebindError(rebound)).toBe('')
        expect(rebound.flow.nodes[0].data.credential).toBe(DEST_ID)
    })

    it('does not need the credential list when the flow has no credential id', () => {
        const plain = { nodes: [{ data: { name: 'stickyNote', inputs: { note: 'hello' } } }], edges: [] }
        expect(flowNeedsCredentialList(plain)).toBe(false)
        expect(flowNeedsCredentialList(flow())).toBe(true)
    })

    it('round-trips a nested config credential id back onto FLOWISE_CREDENTIAL_ID', () => {
        const saved = {
            nodes: [
                {
                    id: 'agentAgentflow_0',
                    data: {
                        id: 'agentAgentflow_0',
                        label: 'Agent',
                        name: 'agentAgentflow',
                        type: 'Agent',
                        inputParams: [
                            { name: 'agentModelConfig', type: 'json' },
                            { name: 'llmModelConfig', type: 'json' },
                            { name: 'conditionAgentModelConfig', type: 'json' },
                            { name: 'agentTools', type: 'json' }
                        ],
                        inputAnchors: [],
                        inputs: {
                            agentModelConfig: { FLOWISE_CREDENTIAL_ID: SOURCE_ID, modelName: 'gpt-5.6-luna' },
                            llmModelConfig: { FLOWISE_CREDENTIAL_ID: SOURCE_ID, modelName: 'gpt-5.6-luna' },
                            conditionAgentModelConfig: { FLOWISE_CREDENTIAL_ID: SOURCE_ID, modelName: 'gpt-5.6-luna' },
                            agentTools: [{ agentSelectedToolConfig: { FLOWISE_CREDENTIAL_ID: SOURCE_ID, toolName: 'lookup' } }]
                        },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(saved)), ['agentAgentflow'], credentials)
        const exportedText = JSON.stringify(exported)
        expect(exportedText).not.toContain(SOURCE_ID)
        expect(exportedText).not.toContain('FLOWISE_CREDENTIAL_ID')
        expect(exported.nodes[0].data.inputs.agentModelConfig.credential).toEqual({
            $credential: { name: 'Bakery model', credentialName: 'openAIApi' }
        })
        const rebound = rebindFlowCredentials(exported, [{ id: DEST_ID, name: 'Bakery model', credentialName: 'openAIApi' }])
        expect(credentialRebindError(rebound)).toBe('')
        const inputs = rebound.flow.nodes[0].data.inputs
        expect(inputs.agentModelConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(inputs.llmModelConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(inputs.conditionAgentModelConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(inputs.agentTools[0].agentSelectedToolConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(inputs.agentModelConfig.modelName).toBe('gpt-5.6-luna')
        expect(inputs.agentTools[0].agentSelectedToolConfig.toolName).toBe('lookup')
        expect(JSON.stringify(rebound.flow)).not.toContain(SOURCE_ID)
    })

    it('keeps a chosen credential when the nested config also has an empty credential field', () => {
        const config = (extra = {}) => ({ credential: '', FLOWISE_CREDENTIAL_ID: SOURCE_ID, modelName: 'gpt-5.6-luna', ...extra })
        const saved = {
            nodes: [
                {
                    id: 'agentAgentflow_0',
                    data: {
                        id: 'agentAgentflow_0',
                        label: 'Agent',
                        name: 'agentAgentflow',
                        type: 'Agent',
                        inputParams: [
                            { name: 'agentModelConfig', type: 'json' },
                            { name: 'llmModelConfig', type: 'json' },
                            { name: 'conditionAgentModelConfig', type: 'json' },
                            { name: 'agentTools', type: 'json' }
                        ],
                        inputAnchors: [],
                        inputs: {
                            agentModelConfig: config(),
                            llmModelConfig: config(),
                            conditionAgentModelConfig: config(),
                            agentTools: [
                                { agentSelectedToolConfig: { credential: '', FLOWISE_CREDENTIAL_ID: SOURCE_ID, toolName: 'lookup' } }
                            ]
                        },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(saved)), ['agentAgentflow'], credentials)
        const exportedText = JSON.stringify(exported)
        expect(exportedText).not.toContain(SOURCE_ID)
        expect(exportedText).not.toContain('FLOWISE_CREDENTIAL_ID')
        for (const key of ['agentModelConfig', 'llmModelConfig', 'conditionAgentModelConfig']) {
            expect(exported.nodes[0].data.inputs[key].credential).toEqual({
                $credential: { name: 'Bakery model', credentialName: 'openAIApi' }
            })
        }
        expect(exported.nodes[0].data.inputs.agentTools[0].agentSelectedToolConfig.credential).toEqual({
            $credential: { name: 'Bakery model', credentialName: 'openAIApi' }
        })
        const rebound = rebindFlowCredentials(exported, [{ id: DEST_ID, name: 'Bakery model', credentialName: 'openAIApi' }])
        expect(credentialRebindError(rebound)).toBe('')
        const inputs = rebound.flow.nodes[0].data.inputs
        expect(inputs.agentModelConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(inputs.llmModelConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(inputs.conditionAgentModelConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(inputs.agentTools[0].agentSelectedToolConfig.FLOWISE_CREDENTIAL_ID).toBe(DEST_ID)
        expect(JSON.stringify(rebound.flow)).not.toContain(SOURCE_ID)
    })

    it('keeps an empty credential slot empty and still imports it', () => {
        const saved = {
            nodes: [
                {
                    id: 'sqlAgent_0',
                    data: {
                        id: 'sqlAgent_0',
                        label: 'SQL Agent',
                        name: 'sqlAgent',
                        type: 'SQLAgent',
                        credential: '',
                        inputParams: [{ name: 'agentModel', type: 'json' }],
                        inputAnchors: [],
                        inputs: {
                            agentModel: { credential: '', modelName: 'gpt-5.6-luna', FLOWISE_CREDENTIAL_ID: '' }
                        },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(saved)), ['sqlAgent'], credentials)
        expect(exported.nodes[0].data.inputs.agentModel.credential).toBe('')
        expect(exported.nodes[0].data.inputs.agentModel.modelName).toBe('gpt-5.6-luna')
        expect(JSON.stringify(exported)).not.toContain('$credential')
        const rebound = rebindFlowCredentials(exported, [])
        expect(credentialRebindError(rebound)).toBe('')
        expect(rebound.flow.nodes[0].data.inputs.agentModel.credential).toBe('')
    })

    it('rebinds a named credential in an Import All bundle and stops when one is missing', () => {
        const exported = generateExportFlowData(JSON.parse(JSON.stringify(flow())), ['chatOpenAI', 'postgreSQLMCP'], credentials)
        const bundle = {
            ChatFlow: [{ id: 'flow-1', name: 'bakery', flowData: JSON.stringify(exported), type: 'CHATFLOW' }],
            Variable: [{ id: 'v1', name: 'shop', value: 'old town' }]
        }
        const ready = rebindCredentialBundle(bundle, [
            { id: DEST_ID, name: 'Bakery model', credentialName: 'openAIApi' },
            { id: POSTGRES_DEST, name: 'Bakery warehouse', credentialName: 'PostgresUrl' }
        ])
        expect(ready.message).toBe('')
        const canvas = JSON.parse(ready.bundle.ChatFlow[0].flowData)
        expect(canvas.nodes[0].data.credential).toBe(DEST_ID)
        expect(canvas.nodes[1].data.credential).toBe(POSTGRES_DEST)
        expect(canvas.nodes[1].data.inputs.mcpActions).toBe('["query"]')
        expect(ready.bundle.Variable).toEqual(bundle.Variable)
        const missing = rebindCredentialBundle(bundle, [{ id: DEST_ID, name: 'Bakery model', credentialName: 'openAIApi' }])
        expect(missing.message).toContain('Bakery warehouse')
        expect(missing.message).toContain('did not create one')
    })

    it('leaves an older export that has no credential mark alone', () => {
        const older = { nodes: [{ data: { name: 'chatOpenAI', inputs: { modelName: 'gpt-5.6-luna' } } }], edges: [] }
        const rebound = rebindFlowCredentials(older, [])
        expect(credentialRebindError(rebound)).toBe('')
        expect(rebound.flow.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
    })

    it('keeps a credential mark when the flow has no credential id to look up', async () => {
        const mark = { $credential: { name: 'Bakery model', credentialName: 'openAIApi' } }
        const saved = {
            nodes: [
                {
                    id: 'chatOpenAI_0',
                    data: {
                        id: 'chatOpenAI_0',
                        label: 'Model',
                        name: 'chatOpenAI',
                        type: 'ChatOpenAI',
                        credential: mark,
                        inputParams: [{ name: 'modelName', type: 'string' }],
                        inputAnchors: [],
                        inputs: { modelName: 'gpt-5.6-luna' },
                        outputAnchors: [],
                        outputs: {},
                        selected: false
                    }
                }
            ],
            edges: []
        }
        expect(flowNeedsCredentialList(saved)).toBe(false)
        let fetched = false
        const exported = await guardCredentialExport(
            flowNeedsCredentialList(saved),
            (credentials) => {
                expect(credentials).toEqual([])
                return generateExportFlowData(JSON.parse(JSON.stringify(saved)), ['chatOpenAI'], credentials)
            },
            async () => {
                fetched = true
                return { data: credentials }
            }
        )
        expect(fetched).toBe(false)
        expect(exported.count).toBe(0)
        expect(exported.notice).toBe('')
        expect(exported.result.nodes[0].data.credential).toEqual(mark)
        expect(exported.result.nodes[0].data.inputs.modelName).toBe('gpt-5.6-luna')
    })
})
