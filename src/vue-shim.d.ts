// For TypeScript on its own (the editor, tsc): .vue files are components. The real
// type-check (pnpm typecheck, vue-tsc) reads the components themselves.
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent;
  export default component;
}

/** The build: short commit hash ('+changes' if built from uncommitted work) and date (vite.config.ts). */
declare const __APP_VERSION__: string;
