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

describe('Google Drive file types', () => {
    const originalFetch = global.fetch

    afterEach(() => {
        global.fetch = originalFetch
    })

    it('loads every file in a folder when File Types is cleared to []', async () => {
        const queries: string[] = []
        global.fetch = jest.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input))
            if (url.pathname.endsWith('/files') && url.searchParams.has('q')) {
                queries.push(url.searchParams.get('q') || '')
                return jsonResponse({ files: [textFile] })
            }
            if (url.searchParams.get('alt') === 'media') return textResponse('folder notes')
            throw new Error(`unexpected fetch ${url}`)
        }) as unknown as typeof fetch

        const loader = new GoogleDrive()
        const docs = await loader.init(
            {
                credential: 'drive-cred',
                inputs: { folderId: 'folder-1', fileTypes: '[]', selectedFiles: '' },
                outputs: { output: 'document' }
            },
            '',
            {}
        )

        expect(queries).toEqual(["'folder-1' in parents and trashed = false"])
        expect(docs).toEqual([
            expect.objectContaining({ pageContent: 'folder notes', metadata: expect.objectContaining({ fileId: 'file-1' }) })
        ])
    })

    it('loads a selected file when File Types is cleared to []', async () => {
        global.fetch = jest.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input))
            if (url.pathname.endsWith('/files/file-1') && url.searchParams.get('alt') !== 'media') return jsonResponse(textFile)
            if (url.searchParams.get('alt') === 'media') return textResponse('selected notes')
            throw new Error(`unexpected fetch ${url}`)
        }) as unknown as typeof fetch

        const loader = new GoogleDrive()
        const docs = await loader.init(
            {
                credential: 'drive-cred',
                inputs: { selectedFiles: 'file-1', fileTypes: '[]' },
                outputs: { output: 'document' }
            },
            '',
            {}
        )

        expect(docs).toEqual([
            expect.objectContaining({ pageContent: 'selected notes', metadata: expect.objectContaining({ fileName: 'notes.txt' }) })
        ])
    })
})
