// For TypeScript on its own (the editor, tsc): .vue files are components. The real
// type-check (npm run typecheck, vue-tsc) reads the components themselves.
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent;
  export default component;
}
