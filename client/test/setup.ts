import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

document.documentElement.lang = 'es'

afterEach(() => {
  cleanup()
  localStorage.clear()
})
