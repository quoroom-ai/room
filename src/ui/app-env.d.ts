declare const __APP_BUILD_ID__: string

interface ImportMetaEnv {
  readonly VITE_CLOUD_URL?: string
  readonly VITE_USDC_BRIDGE?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
