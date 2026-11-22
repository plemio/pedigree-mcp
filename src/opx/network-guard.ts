import type { BrowserContext } from 'playwright-core';

/**
 * Defence in depth: the vendored OPX page can call external services (gene/variant/ontology lookups) on user
 * actions we never trigger. Only the local static server's origin is allowed; everything else is aborted.
 */
export async function blockExternalRequests(
    context: BrowserContext,
    allowedOrigin: string,
    onBlocked: (url: string) => void = () => undefined,
): Promise<void> {
    await context.route('**/*', route => {
        const url = route.request().url();
        if (
            url.startsWith(`${allowedOrigin}/`) ||
            url.startsWith('data:') ||
            url.startsWith('blob:') ||
            url === 'about:blank'
        ) {
            void route.continue();
            return;
        }
        onBlocked(url);
        void route.abort('blockedbyclient');
    });
}
