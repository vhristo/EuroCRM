import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
export const STANDALONE_DIR = path.join(ROOT, '.next/standalone')
/** Server logs and screenshots of the last run. */
export const RESULTS_DIR = path.join(ROOT, 'test-results')
