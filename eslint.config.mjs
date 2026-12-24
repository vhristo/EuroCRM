import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'

export default defineConfig([
  ...nextVitals,
  {
    rules: {
      // Only relevant to React Compiler, which this project does not use.
      'react-hooks/incompatible-library': 'off',
      // Forms copy fetched records into local state on load. Worth cleaning up,
      // but not a bug, so it should not fail the lint run.
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
  globalIgnores(['.next/**', 'out/**', 'build/**', 'test-results/**', 'next-env.d.ts']),
])
