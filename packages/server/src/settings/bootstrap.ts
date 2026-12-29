// Imported first by every server command (commands/base.ts), so the admin settings file is in the environment
// before any module reads it. packages/server/.env is loaded here first and counts as host-set.
import './loadServerEnv'
import { applyAdminSettings, StartState } from './apply'
import { COORDINATOR_EXIT_CODE } from '../startup/coordinatorRecovery'
import { initPostgresSettings, postgresSettings, requireVerifiedSettingsSelection, SettingsStorageError } from './postgres'
import { guardedEncryptionKeyOverwrite, requiresEncryptionKeyOverride } from './settingAlias'
import { settingsDir } from './store'

if (requiresEncryptionKeyOverride(process.env)) guardedEncryptionKeyOverwrite(process.env)
const dir = settingsDir()
function checkRecovery(error: unknown) {
    if (process.env.CUTTLELY_STORAGE_RECOVERY === '1' && error instanceof SettingsStorageError && error.transient) {
        process.stderr.write('PostgreSQL is unavailable during coordinator recovery. Retrying.\n')
        process.exit(COORDINATOR_EXIT_CODE)
    }
}
try {
    initPostgresSettings(dir, process.env, process.argv[2] === 'start')
} catch (error) {
    checkRecovery(error)
    throw error
}

let state: StartState
try {
    requireVerifiedSettingsSelection()
    state = applyAdminSettings(process.env, { start: process.argv[2] === 'start' })
} catch (error) {
    checkRecovery(error)
    if (postgresSettings(dir) || process.env.CUTTLELY_CREDENTIAL_GENERATION) throw error
    state = {
        dir: '',
        ignored: false,
        byStartScript: false,
        hostKeys: [],
        atStart: {},
        applied: [],
        unreadable: [],
        problems: [`The settings file could not be applied (${error instanceof Error ? error.name : 'error'}).`]
    }
}

export const startState: StartState = state
