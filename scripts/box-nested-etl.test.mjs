// An ETL pipeline with Include subfolders reads a paged child folder through the existing Box listing.
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { CrashSignal } from '../packages/etl/faults.mjs'
import { api, check, WS } from '../packages/etl/check/lib.mjs'

const require = createRequire(import.meta.url)
const { ingestBox, documentsForIndex } = require('../packages/components/dist/src/box/index.js')

const settings = { batchSize: 8, concurrency: 1, maxRetries: 0, maxErrors: 5 }

function boxItem(partial) {
    return {
        id: 'file-1',
        type: 'file',
        name: 'notes.txt',
        etag: '1',
        version: 'v1',
        size: 12,
        sha1: '',
        modifiedAt: '2026-01-01T00:00:00Z',
        parentId: 'folder-a',
        ancestorIds: ['0', 'folder-a'],
        ...partial
    }
}

const rootFile = boxItem({ id: 'root-1', name: 'root-one.txt' })
const rootFileNext = boxItem({ id: 'root-2', name: 'root-two.txt' })
const childFolder = boxItem({
    id: 'folder-child',
    type: 'folder',
    name: 'Nested',
    parentId: 'folder-a',
    ancestorIds: ['0', 'folder-a'],
    size: 0
})
const nestedFile = boxItem({
    id: 'nested-1',
    name: 'nested-one.txt',
    parentId: 'folder-child',
    ancestorIds: ['0', 'folder-a', 'folder-child']
})
const outsideFile = boxItem({
    id: 'outside-1',
    name: 'outside.txt',
    parentId: 'folder-b',
    ancestorIds: ['0', 'folder-b']
})
const allowedFolder = boxItem({
    id: 'folder-a',
    type: 'folder',
    name: 'Allowed',
    parentId: '0',
    ancestorIds: ['0'],
    size: 0
})

const call = {
    workspaceId: WS,
    sleep: async () => undefined,
    connection: {
        workspaceId: WS,
        connectionKind: 'user',
        folderIds: ['folder-a'],
        allowWrites: false,
        maxBytes: 10 * 1024 * 1024
    },
    client: {
        async currentUser() {
            return { id: 'box-user-1' }
        },
        async getFolder(folderId) {
            if (folderId === 'folder-a') return allowedFolder
            if (folderId === 'folder-child') return childFolder
            throw new Error('missing folder')
        },
        async listFolder(folderId, marker) {
            if (folderId === 'folder-a' && !marker) return { items: [rootFile, childFolder], nextMarker: 'page-2' }
            if (folderId === 'folder-a' && marker === 'page-2') return { items: [rootFileNext] }
            if (folderId === 'folder-child') return { items: [nestedFile, outsideFile] }
            return { items: [] }
        },
        async getFile(fileId) {
            const found = [rootFile, rootFileNext, nestedFile, outsideFile].find((item) => item.id === fileId)
            if (!found) throw new Error('missing file')
            return found
        },
        async download(fileId) {
            return Buffer.from(`text ${fileId}`)
        },
        async search() {
            return { items: [] }
        },
        async findByName() {
            return null
        },
        async uploadNew() {
            throw new Error('upload should not run')
        },
        async uploadVersion() {
            throw new Error('version should not run')
        }
    }
}

async function init(nodeData) {
    const pinned = typeof nodeData.inputs?.boxPinnedVersion === 'string' ? nodeData.inputs.boxPinnedVersion : ''
    const selected = nodeData.inputs?.selectedFiles
    const fileIds = typeof selected === 'string' && selected ? [selected] : undefined
    const options = {}
    if (nodeData.inputs?.boxMetadataOnly) options.metadataOnly = true
    if (pinned) options.pinnedVersion = pinned
    const result = await ingestBox(call, { fileIds, recursive: nodeData.inputs?.includeSubfolders === true, maxFiles: 100 }, [], options)
    return documentsForIndex(result)
}

const flow = {
    nodes: [
        {
            id: 'box-nested',
            data: {
                name: 'box',
                label: 'Box',
                category: 'Document Loaders',
                inputs: { includeSubfolders: true, folderIds: 'folder-a' }
            }
        },
        {
            id: 'tx',
            data: { name: 'etlTransform', label: 'Clean & Transform', category: 'ETL', inputs: { keyTemplate: '{{source}}' } }
        },
        {
            id: 'emb',
            data: { name: 'localHashEmbeddings', label: 'Local Hash Embeddings', category: 'Embeddings', inputs: { dimensions: 8 } }
        },
        {
            id: 'vs',
            data: {
                name: 'etlLocalVectorStore',
                label: 'Local Vector Store',
                category: 'Vector Stores',
                inputs: { collection: 'box-nested' }
            }
        }
    ],
    edges: [
        { source: 'box-nested', target: 'tx' },
        { source: 'tx', target: 'vs' },
        { source: 'emb', target: 'vs' }
    ]
}

describe('Box nested ETL', () => {
    it('reads files in nested folders across pages and leaves an outside file out', async () => {
        const etlStore = await import('../packages/etl/store.mjs')
        api.configureRunner({ contextFor: () => ({ componentNodes: { box: { init } }, workspaceId: WS }) })
        try {
            const saved = await api.recordVersion({ workspaceId: WS, id: 'box-nested', name: 'Box nested', flowData: flow })
            check('a nested Box pipeline compiles', saved.problems.length === 0, saved.problems.join('; '))
            const started = await api.startRun('box-nested', { mode: 'incremental', settings })
            await api.waitForIdle()
            const detail = JSON.parse(JSON.stringify(await api.runDetail(started.id)))
            const sources = (await etlStore.all('SELECT source_id FROM records WHERE pipeline_id = ?', ['box-nested'])).map(
                (row) => row.source_id
            )
            check(
                'an ETL pipeline reads files in nested Box folders across pages',
                detail.status === 'succeeded' &&
                    detail.counters?.box?.processed === 3 &&
                    detail.counters?.box?.unchanged === 0 &&
                    sources.includes('box-nested:root-1') &&
                    sources.includes('box-nested:root-2') &&
                    sources.includes('box-nested:nested-1') &&
                    !sources.includes('box-nested:outside-1'),
                JSON.stringify({ status: detail.status, error: detail.error, box: detail.counters?.box, sources })
            )
        } finally {
            api.configureRunner({ contextFor: () => ({}) })
        }
    })

    it('does not index a file that moves during the download', async () => {
        const inside = {
            id: 'file-race',
            type: 'file',
            name: 'race.txt',
            etag: '1',
            version: 'v1',
            size: 11,
            sha1: '',
            modifiedAt: '2026-01-01T00:00:00Z',
            parentId: 'folder-a',
            ancestorIds: ['0', 'folder-a']
        }
        const outside = { ...inside, parentId: 'folder-b', ancestorIds: ['0', 'folder-b'] }
        let reads = 0
        let downloads = 0
        const raceCall = {
            workspaceId: WS,
            sleep: async () => undefined,
            connection: call.connection,
            client: {
                ...call.client,
                async listFolder(folderId) {
                    if (folderId === 'folder-a') return { items: [inside] }
                    return { items: [] }
                },
                async getFile() {
                    reads += 1
                    return reads === 1 ? inside : outside
                },
                async download() {
                    downloads += 1
                    return Buffer.from('moved text')
                }
            }
        }
        const raceInit = async (nodeData) => {
            const pinned = typeof nodeData.inputs?.boxPinnedVersion === 'string' ? nodeData.inputs.boxPinnedVersion : ''
            const selected = nodeData.inputs?.selectedFiles
            const fileIds = typeof selected === 'string' && selected ? [selected] : undefined
            const options = {}
            if (nodeData.inputs?.boxMetadataOnly) options.metadataOnly = true
            if (pinned) options.pinnedVersion = pinned
            const result = await ingestBox(raceCall, { fileIds, recursive: false, maxFiles: 100 }, [], options)
            return documentsForIndex(result)
        }
        const etlStore = await import('../packages/etl/store.mjs')
        api.configureRunner({ contextFor: () => ({ componentNodes: { box: { init: raceInit } }, workspaceId: WS }) })
        try {
            const saved = await api.recordVersion({
                workspaceId: WS,
                id: 'box-move',
                name: 'Box move',
                flowData: {
                    ...flow,
                    nodes: flow.nodes.map((node) =>
                        node.id === 'box-nested'
                            ? { ...node, id: 'box-move', data: { ...node.data, inputs: { folderIds: 'folder-a' } } }
                            : node.id === 'vs'
                            ? { ...node, data: { ...node.data, inputs: { collection: 'box-move' } } }
                            : node
                    ),
                    edges: flow.edges.map((edge) => ({
                        ...edge,
                        source: edge.source === 'box-nested' ? 'box-move' : edge.source
                    }))
                }
            })
            check('a download race pipeline compiles', saved.problems.length === 0, saved.problems.join('; '))
            const started = await api.startRun('box-move', { mode: 'incremental', settings })
            await api.waitForIdle()
            const detail = JSON.parse(JSON.stringify(await api.runDetail(started.id)))
            const sources = (await etlStore.all('SELECT source_id FROM records WHERE pipeline_id = ?', ['box-move'])).map(
                (row) => row.source_id
            )
            check(
                'a file that moves during download is not indexed',
                downloads === 1 &&
                    detail.counters?.box?.failed === 1 &&
                    detail.counters?.box?.processed === 0 &&
                    !sources.includes('box-move:file-race'),
                JSON.stringify({ downloads, status: detail.status, error: detail.error, box: detail.counters?.box, sources })
            )
        } finally {
            api.configureRunner({ contextFor: () => ({}) })
        }
    })

    it('keeps a removal saved in the sweep delete when the process stops after that commit', async () => {
        let hideNested = false
        let crashAfterCommit = false
        const sweepCall = {
            ...call,
            client: {
                ...call.client,
                async listFolder(folderId, marker) {
                    if (hideNested && folderId === 'folder-child') return { items: [] }
                    return call.client.listFolder(folderId, marker)
                }
            }
        }
        const sweepInit = async (nodeData) => {
            const pinned = typeof nodeData.inputs?.boxPinnedVersion === 'string' ? nodeData.inputs.boxPinnedVersion : ''
            const selected = nodeData.inputs?.selectedFiles
            const fileIds = typeof selected === 'string' && selected ? [selected] : undefined
            const options = {}
            if (nodeData.inputs?.boxMetadataOnly) options.metadataOnly = true
            if (pinned) options.pinnedVersion = pinned
            const result = await ingestBox(
                sweepCall,
                { fileIds, recursive: nodeData.inputs?.includeSubfolders === true, maxFiles: 100 },
                [],
                options
            )
            return documentsForIndex(result)
        }
        const sweepFlow = {
            ...flow,
            nodes: flow.nodes.map((node) =>
                node.id === 'box-nested'
                    ? { ...node, id: 'box-sweep-crash' }
                    : node.id === 'vs'
                    ? { ...node, data: { ...node.data, inputs: { collection: 'box-sweep-crash' } } }
                    : node
            ),
            edges: flow.edges.map((edge) => ({
                ...edge,
                source: edge.source === 'box-nested' ? 'box-sweep-crash' : edge.source
            }))
        }
        const etlStore = await import('../packages/etl/store.mjs')
        api.configureRunner({
            contextFor: () => ({
                componentNodes: { box: { init: sweepInit } },
                workspaceId: WS,
                faults: {
                    sweepDeleteCommitted() {
                        if (crashAfterCommit) throw new CrashSignal('sweepDeleteCommitted')
                    }
                }
            })
        })
        try {
            const saved = await api.recordVersion({
                workspaceId: WS,
                id: 'box-sweep-crash',
                name: 'Box sweep crash',
                flowData: sweepFlow
            })
            check('a sweep-crash pipeline compiles', saved.problems.length === 0, saved.problems.join('; '))
            const indexed = await api.startRun('box-sweep-crash', { mode: 'incremental', settings })
            await api.waitForIdle()
            const indexedDetail = JSON.parse(JSON.stringify(await api.runDetail(indexed.id)))
            check(
                'the sweep-crash pipeline indexes the nested file first',
                indexedDetail.status === 'succeeded' && indexedDetail.counters?.box?.processed === 3,
                JSON.stringify({ status: indexedDetail.status, error: indexedDetail.error, box: indexedDetail.counters?.box })
            )
            hideNested = true
            crashAfterCommit = true
            const crashed = await api.startRun('box-sweep-crash', { mode: 'incremental', settings })
            await api.waitForIdle()
            const held = JSON.parse(JSON.stringify(await api.runDetail(crashed.id)))
            const pending = Array.isArray(held.counters?.boxPendingRemoved) ? held.counters.boxPendingRemoved : []
            const left = (await etlStore.all('SELECT source_id FROM records WHERE pipeline_id = ?', ['box-sweep-crash'])).map(
                (row) => row.source_id
            )
            check(
                'a crash after the sweep delete commits keeps the removed file id',
                held.status === 'running' &&
                    held.checkpoint?.phase === 'sweep' &&
                    pending.includes('nested-1') &&
                    !left.includes('box-sweep-crash:nested-1'),
                JSON.stringify({ status: held.status, error: held.error, checkpoint: held.checkpoint, pending, left })
            )
            crashAfterCommit = false
            const resumed = await api.resumeInterruptedRuns()
            check('restart resumes the sweep after the committed delete', resumed.includes(held.id), resumed.join())
            await api.waitForIdle()
            const done = JSON.parse(JSON.stringify(await api.runDetail(held.id)))
            check(
                'resume reports the removal saved with the delete',
                done.status === 'succeeded' &&
                    done.counters?.box?.removed === 1 &&
                    done.summary?.box?.removedIds?.includes('nested-1') &&
                    done.counters?.box?.removedIds?.includes('nested-1'),
                JSON.stringify({ status: done.status, error: done.error, box: done.counters?.box, summary: done.summary?.box })
            )
        } finally {
            api.configureRunner({ contextFor: () => ({}) })
        }
    })

    it('finishes a sweep batch that stopped after the vector delete and before the ledger commit', async () => {
        let hideNested = false
        let crashAfterVectors = false
        const gapCall = {
            ...call,
            client: {
                ...call.client,
                async listFolder(folderId, marker) {
                    if (hideNested && folderId === 'folder-child') return { items: [] }
                    return call.client.listFolder(folderId, marker)
                }
            }
        }
        const gapInit = async (nodeData) => {
            const pinned = typeof nodeData.inputs?.boxPinnedVersion === 'string' ? nodeData.inputs.boxPinnedVersion : ''
            const selected = nodeData.inputs?.selectedFiles
            const fileIds = typeof selected === 'string' && selected ? [selected] : undefined
            const options = {}
            if (nodeData.inputs?.boxMetadataOnly) options.metadataOnly = true
            if (pinned) options.pinnedVersion = pinned
            const result = await ingestBox(
                gapCall,
                { fileIds, recursive: nodeData.inputs?.includeSubfolders === true, maxFiles: 100 },
                [],
                options
            )
            return documentsForIndex(result)
        }
        const gapFlow = {
            ...flow,
            nodes: flow.nodes.map((node) =>
                node.id === 'box-nested'
                    ? { ...node, id: 'box-sweep-gap' }
                    : node.id === 'vs'
                    ? { ...node, data: { ...node.data, inputs: { collection: 'box-sweep-gap' } } }
                    : node
            ),
            edges: flow.edges.map((edge) => ({
                ...edge,
                source: edge.source === 'box-nested' ? 'box-sweep-gap' : edge.source
            }))
        }
        const etlStore = await import('../packages/etl/store.mjs')
        api.configureRunner({
            contextFor: () => ({
                componentNodes: { box: { init: gapInit } },
                workspaceId: WS,
                faults: {
                    sweepVectorsDeleted() {
                        if (crashAfterVectors) throw new CrashSignal('sweepVectorsDeleted')
                    }
                }
            })
        })
        try {
            const saved = await api.recordVersion({
                workspaceId: WS,
                id: 'box-sweep-gap',
                name: 'Box sweep gap',
                flowData: gapFlow
            })
            check('a vector-delete gap pipeline compiles', saved.problems.length === 0, saved.problems.join('; '))
            const indexed = await api.startRun('box-sweep-gap', { mode: 'incremental', settings })
            await api.waitForIdle()
            const indexedDetail = JSON.parse(JSON.stringify(await api.runDetail(indexed.id)))
            check(
                'the vector-delete gap pipeline indexes the nested file first',
                indexedDetail.status === 'succeeded' && indexedDetail.counters?.box?.processed === 3,
                JSON.stringify({ status: indexedDetail.status, error: indexedDetail.error, box: indexedDetail.counters?.box })
            )
            hideNested = true
            crashAfterVectors = true
            const crashed = await api.startRun('box-sweep-gap', { mode: 'incremental', settings })
            await api.waitForIdle()
            const held = JSON.parse(JSON.stringify(await api.runDetail(crashed.id)))
            const pending = Array.isArray(held.counters?.boxPendingRemoved) ? held.counters.boxPendingRemoved : []
            const batchIds = Array.isArray(held.counters?.sweepBatch?.ids) ? held.counters.sweepBatch.ids : []
            const pendingDeleteIds = Array.isArray(held.checkpoint?.pendingDeleteIds) ? held.checkpoint.pendingDeleteIds : []
            const left = (await etlStore.all('SELECT source_id FROM records WHERE pipeline_id = ?', ['box-sweep-gap'])).map(
                (row) => row.source_id
            )
            check(
                'a crash after the vector delete keeps the stale batch and the ledger row',
                held.status === 'running' &&
                    held.checkpoint?.phase === 'sweep' &&
                    batchIds.length > 0 &&
                    pendingDeleteIds.length > 0 &&
                    !pending.includes('nested-1') &&
                    left.includes('box-sweep-gap:nested-1') &&
                    !String(held.error || '').includes('store_count_mismatch'),
                JSON.stringify({
                    status: held.status,
                    error: held.error,
                    checkpoint: held.checkpoint,
                    batch: batchIds.length,
                    pending,
                    left
                })
            )
            crashAfterVectors = false
            const resumed = await api.resumeInterruptedRuns()
            check('restart resumes the sweep after the vector delete', resumed.includes(held.id), resumed.join())
            await api.waitForIdle()
            const done = JSON.parse(JSON.stringify(await api.runDetail(held.id)))
            check(
                'resume finishes the saved batch without a store count mismatch',
                done.status === 'succeeded' &&
                    !String(done.error || '').includes('store_count_mismatch') &&
                    done.counters?.box?.removed === 1 &&
                    done.counters?.box?.removedIds?.includes('nested-1') &&
                    done.summary?.box?.removedIds?.includes('nested-1') &&
                    !(await etlStore.all('SELECT source_id FROM records WHERE pipeline_id = ?', ['box-sweep-gap'])).some(
                        (row) => row.source_id === 'box-sweep-gap:nested-1'
                    ),
                JSON.stringify({ status: done.status, error: done.error, box: done.counters?.box, summary: done.summary?.box })
            )
        } finally {
            api.configureRunner({ contextFor: () => ({}) })
        }
    })
})
