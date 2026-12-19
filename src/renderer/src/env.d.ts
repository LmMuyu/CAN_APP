/// <reference types="vite/client" />

import type { CanApi } from '@shared/api'

declare global {
  interface Window {
    canAPI: CanApi
  }
}

export {}
