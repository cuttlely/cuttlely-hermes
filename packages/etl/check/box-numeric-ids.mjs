// A per-file Box reload passes the file id as a plain string. A numeric id must stay selected.
import { createRequire } from 'node:module'
import { check } from './lib.mjs'
import { sourceUnits } from '../sources.mjs'

const { selectedActions } = createRequire(import.meta.url)('../../components/dist/src/box/index.js')

const seen = []
const box = {
    async init(nodeData) {
        const selected = nodeData.inputs?.selectedFiles
        seen.push(selected)
        if (nodeData.inputs?.boxMetadataOnly) {
            return {
                boxFiles: [
                    { fileId: '987654321', version: 'v8' },
                    { fileId: '123456789', version: 'v9' }
                ],
                boxCounts: { skipped: 0 },
                boxSkippedIds: []
            }
        }
        const ids = selectedActions(selected)
        if (!ids?.length) return [{ pageContent: 'folder scan', metadata: { boxFileId: 'unrelated' } }]
        return ids.map((fileId) => ({ pageContent: `file ${fileId}`, metadata: { boxFileId: fileId } }))
    }
}

const units = []
for await (const unit of sourceUnits(
    { nodeName: 'box', nodeId: 'box-nums', label: 'Box', inputs: { folderIds: '111' } },
    { componentNodes: { box } }
)) {
    const docs = []
    for await (const doc of unit.docs()) docs.push(doc)
    units.push({ key: unit.key, docs })
}

check(
    'ETL reloads a numeric Box file id without scanning the folder',
    seen.includes('123456789') &&
        seen.includes('987654321') &&
        units.map((unit) => unit.key).join() === '123456789,987654321' &&
        units.every((unit) => unit.docs.length === 1 && unit.docs[0].pageContent === `file ${unit.key}`) &&
        units.every((unit) => unit.docs[0].metadata.boxFileId === unit.key),
    JSON.stringify({ seen, units })
)
