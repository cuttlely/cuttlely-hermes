jest.mock('../../../src/utils', () => {
    const actual = jest.requireActual('../../../src/utils')
    return {
        ...actual,
        getCredentialData: jest.fn(async () => ({ access_token: 'token', connectionKind: 'user' })),
        getCredentialParam: jest.fn((key: string, data: Record<string, string>) => data?.[key]),
        refreshOAuth2Token: jest.fn(async (_id: unknown, data: unknown) => data)
    }
})

const Box = require('./Box').nodeClass

function fileRecord(id: string, name = 'notes.txt') {
    return {
        type: 'file',
        id,
        name,
        etag: '1',
        size: 5,
        sha1: 'abc',
        modified_at: '2026-01-01T00:00:00Z',
        parent: { id: '111' },
        path_collection: { entries: [{ id: '0' }, { id: '111' }] },
        file_version: { id: 'v1' }
    }
}

function httpResponse(body: string) {
    const bytes = Buffer.from(body)
    return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: () => 'application/json' },
        text: async () => body,
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        body: null
    }
}

async function load(selectedFiles: string | string[]) {
    const urls: string[] = []
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input))
        urls.push(url.pathname)
        if (url.pathname === '/2.0/users/me') return httpResponse(JSON.stringify({ id: 'box-user-1' }))
        const fileMatch = url.pathname.match(/^\/2\.0\/files\/([^/]+)$/)
        if (fileMatch) return httpResponse(JSON.stringify(fileRecord(decodeURIComponent(fileMatch[1]))))
        if (url.pathname.endsWith('/content')) return httpResponse('hello')
        if (url.pathname.includes('/folders/')) {
            return httpResponse(
                JSON.stringify({
                    entries: [fileRecord('123456789', 'one.txt'), fileRecord('555555555', 'other.txt')],
                    next_marker: ''
                })
            )
        }
        throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch

    const loader = new Box()
    const docs = await loader.init(
        {
            credential: 'box-cred',
            inputs: { folderIds: '111', selectedFiles, fileTypes: '["txt"]' },
            outputs: { output: 'document' }
        },
        '',
        { workspaceId: 'ws-box' }
    )
    return { urls, docs }
}

describe('numeric Box file selection', () => {
    const originalFetch = global.fetch
    afterEach(() => {
        global.fetch = originalFetch
    })

    it('loads one numeric file id and does not scan the folder', async () => {
        const { urls, docs } = await load('123456789')
        expect(urls.some((path) => path.includes('/folders/'))).toBe(false)
        expect(urls).toEqual(expect.arrayContaining(['/2.0/files/123456789', '/2.0/files/123456789/content']))
        expect(docs.map((doc: { metadata: { boxFileId: string } }) => doc.metadata.boxFileId)).toEqual(['123456789'])
    })

    it('loads a raw numeric string array and does not scan the folder', async () => {
        const { urls, docs } = await load(['123456789'])
        expect(urls.some((path) => path.includes('/folders/'))).toBe(false)
        expect(urls).toEqual(expect.arrayContaining(['/2.0/files/123456789', '/2.0/files/123456789/content']))
        expect(docs.map((doc: { metadata: { boxFileId: string } }) => doc.metadata.boxFileId)).toEqual(['123456789'])
    })

    it('loads a JSON list and a comma list of numeric file ids', async () => {
        const json = await load('["123456789","987654321"]')
        expect(json.urls.some((path) => path.includes('/folders/'))).toBe(false)
        expect(json.docs.map((doc: { metadata: { boxFileId: string } }) => doc.metadata.boxFileId).sort()).toEqual([
            '123456789',
            '987654321'
        ])
        const commas = await load('123456789,987654321')
        expect(commas.urls.some((path) => path.includes('/folders/'))).toBe(false)
        expect(commas.docs.map((doc: { metadata: { boxFileId: string } }) => doc.metadata.boxFileId).sort()).toEqual([
            '123456789',
            '987654321'
        ])
    })
})
