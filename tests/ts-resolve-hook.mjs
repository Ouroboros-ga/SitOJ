import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (
            (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/'))
            && context.parentURL
            && !/\.(?:[cm]?ts|[cm]?js|json|node)$/.test(specifier)
        ) {
            const candidateTs = new URL(`${specifier}.ts`, context.parentURL);
            if (existsSync(fileURLToPath(candidateTs))) {
                return nextResolve(candidateTs.href, context);
            }
            const candidateIndexTs = new URL(`${specifier.replace(/\/$/, '')}/index.ts`, context.parentURL);
            if (existsSync(fileURLToPath(candidateIndexTs))) {
                return nextResolve(candidateIndexTs.href, context);
            }
        }
        return nextResolve(specifier, context);
    },
});
