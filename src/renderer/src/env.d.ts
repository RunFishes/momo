/// <reference types="vite/client" />
import type { Bridge } from '@shared/types'

declare global {
  interface Window {
    studio: Bridge
  }
}

declare module '*.module.less' {
  const classes: Record<string, string>
  export default classes
}
