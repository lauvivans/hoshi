import js from '@eslint/js'
import globals from 'globals'

export default [
  { ignores: ['dist/', 'supabase/'] },
  js.configs.recommended,
  { languageOptions: { globals: globals.node } },
  { files: ['src/**'], languageOptions: { globals: globals.browser } },
]
