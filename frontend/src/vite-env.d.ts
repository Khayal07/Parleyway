/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Origin of the Parleyway API, e.g. https://parleyway-api.vercel.app (empty in local dev) */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
