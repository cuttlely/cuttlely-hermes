jest.mock('../../../src', () => {
    const { convertMultiOptionsToStringArray, handleEscapeCharacters } = jest.requireActual('../../../src/utils')
    return {
        convertMultiOptionsToStringArray,
        handleEscapeCharacters,
        getCredentialData: jest.fn(async () => ({})),
        refreshOAuth2Token: jest.fn(async (_id: unknown, data: unknown) => data),
        getCredentialParam: jest.fn(() => 'token')
    }
})

const GoogleDrive = require('./GoogleDrive').nodeClass

const defaultFileTypes = [
    'application/vnd.google-apps.document',
    'application/vnd.google-apps.spreadsheet',
    'application/vnd.google-apps.presentation',
    'text/plain',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]

const textFile = {
    id: 'file-1',
    name: 'notes.txt',
    mimeType: 'text/plain',
    size: '11',
    createdTime: '2026-01-01T00:00:00.000Z',
    modifiedTime: '2026-01-02T00:00:00.000Z',
    parents: ['folder-1'],
    webViewLink: 'https://example.com/notes'
}

function jsonResponse(body: unknown) {
    return {
        ok: true,
        statusText: 'OK',
        json: async () => body,
        text: async () => '',
        headers: { get: () => 'application/json' }
    }
}

function textResponse(body: string) {
    return {
        ok: true,
        statusText: 'OK',
        json: async () => ({}),
        text: async () => body,
        headers: { get: (name: string) => (name === 'content-type' ? 'text/plain' : '') }
    }
}

async function ingest(fileTypes: unknown) {
    const queries: string[] = []
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/files') && url.searchParams.has('q')) {
            const query = url.searchParams.get('q') || ''
            queries.push(query)
            const listed = !query.includes('mimeType=') || query.includes("mimeType='text/plain'") ? [textFile] : []
            return jsonResponse({ files: listed })
        }
        if (url.pathname.endsWith('/files/file-1') && url.searchParams.get('alt') !== 'media') return jsonResponse(textFile)
        if (url.searchParams.get('alt') === 'media') return textResponse('drive notes')
        throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    const loader = new GoogleDrive()
    const folder = await loader.init(
        {
            credential: 'drive-cred',
            inputs: { folderId: 'folder-1', fileTypes, selectedFiles: '' },
            outputs: { output: 'document' }
        },
        '',
        {}
    )
    const selected = await loader.init(
        {
            credential: 'drive-cred',
            inputs: { selectedFiles: 'file-1', fileTypes },
            outputs: { output: 'document' }
        },
        '',
        {}
    )
    return { queries, folder, selected }
}

describe('Google Drive file types', () => {
    const originalFetch = global.fetch

    afterEach(() => {
        global.fetch = originalFetch
    })

    it('keeps a real default array as a MIME filter for folder and selected-file ingest', async () => {
        const { queries, folder, selected } = await ingest(defaultFileTypes)
        expect(queries).toHaveLength(1)
        for (const mimeType of defaultFileTypes) expect(queries[0]).toContain(`mimeType='${mimeType}'`)
        expect(folder).toEqual([expect.objectContaining({ pageContent: 'drive notes' })])
        expect(selected).toEqual([
            expect.objectContaining({ pageContent: 'drive notes', metadata: expect.objectContaining({ fileName: 'notes.txt' }) })
        ])
    })

    it.each([[['application/pdf']], ['["application/pdf"]']])('filters folder and selected files for %j', async (fileTypes) => {
        const { queries, folder, selected } = await ingest(fileTypes)
        expect(queries[0]).toContain("mimeType='application/pdf'")
        expect(queries[0]).not.toContain("mimeType='text/plain'")
        expect(folder).toEqual([])
        expect(selected).toEqual([])
    })

    it.each(['[]', '', undefined])('loads folder and selected files when File Types is %p', async (fileTypes) => {
        const { queries, folder, selected } = await ingest(fileTypes)
        expect(queries).toEqual(["'folder-1' in parents and trashed = false"])
        expect(folder).toEqual([expect.objectContaining({ pageContent: 'drive notes' })])
        expect(selected).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ fileId: 'file-1' }) })])
    })
})
