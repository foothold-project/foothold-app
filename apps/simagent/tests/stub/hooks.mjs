const STUB = new URL('./world.mjs', import.meta.url).href;
export async function resolve(specifier, context, next) {
  if (specifier === './world.mjs' && context.parentURL?.endsWith('/apps/simagent/child.mjs')) return { url: STUB, shortCircuit: true };
  return next(specifier, context);
}
