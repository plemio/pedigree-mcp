import {
    chromium,
    type Browser,
    type BrowserContext,
    type Page,
} from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { PedigreeError, mapOpxError } from './errors.js';
import {
    createBrowserInstaller,
    type BrowserEnsurer,
} from './browser-install.js';
import { startStaticServer, type StaticServer } from './static-server.js';
import {
    PAGE_INIT_SCRIPT,
    isEditorReady,
    renderInPage,
    type PageRenderResult,
    type PersonBox,
} from './page-script.js';

export type { PersonBox } from './page-script.js';

export interface RendererConfig {
    /** Close Chromium after this much idle time. */
    idleMs: number;
    /** Hard ceiling on concurrent pages (1 page normally, grows only when renders overlap). */
    maxPages: number;
    renderTimeoutMs: number;
    /** Overrides Playwright's own browser lookup (e.g. a system Chromium). */
    chromiumPath?: string;
    launchArgs: string[];
    opxRoot: string;
}

export interface RenderRequest {
    xml: string;
    format: 'png' | 'svg';
    dpi: 150 | 300 | 600;
    legend: boolean;
    maxDimension: number;
}

export interface RenderOutput {
    format: 'png' | 'svg';
    png?: Buffer;
    svg?: string;
    width: number;
    height: number;
    individualCount: number;
    generationCount: number;
    personBoxes: PersonBox[];
}

export interface RendererStats {
    browserRunning: boolean;
    pages: number;
    busyPages: number;
    queued: number;
    launches: number;
    peakPages: number;
}

const DEFAULT_ARGS = [
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-sandbox',
];

export function configFromEnv(
    env: NodeJS.ProcessEnv = process.env,
): RendererConfig {
    const int = (key: string, fallback: number): number => {
        const n = Number.parseInt(env[key] ?? '', 10);
        return Number.isFinite(n) && n > 0 ? n : fallback;
    };
    return {
        idleMs: int('PEDIGREE_IDLE_MS', 3 * 60_000),
        maxPages: int('PEDIGREE_MAX_PAGES', 2),
        renderTimeoutMs: int('PEDIGREE_RENDER_TIMEOUT_MS', 60_000),
        ...(env.PEDIGREE_CHROMIUM_PATH && {
            chromiumPath: env.PEDIGREE_CHROMIUM_PATH,
        }),
        launchArgs: env.PEDIGREE_CHROMIUM_ARGS
            ? env.PEDIGREE_CHROMIUM_ARGS.split(' ').filter(Boolean)
            : DEFAULT_ARGS,
        opxRoot: fileURLToPath(new URL('../../vendor/opx', import.meta.url)),
    };
}

interface Slot {
    page?: Page;
    context?: BrowserContext;
    busy: boolean;
    /** Resolves once the page is clean again (reloaded) or discarded. */
    ready: Promise<void>;
}

function pngSize(buf: Buffer): { width: number; height: number } {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function svgSize(svg: string): { width: number; height: number } {
    const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
    const num = (attr: string): number =>
        Number.parseFloat(
            new RegExp(`\\s${attr}="([\\d.]+)"`).exec(root)?.[1] ?? '0',
        );
    return { width: num('width'), height: num('height') };
}

function scaleSvg(
    svg: string,
    maxDimension: number,
): { svg: string; width: number; height: number } {
    const { width, height } = svgSize(svg);
    const longest = Math.max(width, height);
    if (!longest || longest <= maxDimension) return { svg, width, height };
    const k = maxDimension / longest;
    const w = +(width * k).toFixed(1);
    const h = +(height * k).toFixed(1);
    const root = /<svg\b[^>]*>/.exec(svg)![0];
    const scaled = root
        .replace(/(\swidth=")[\d.]+(")/, `$1${w}$2`)
        .replace(/(\sheight=")[\d.]+(")/, `$1${h}$2`);
    return { svg: svg.replace(root, scaled), width: w, height: h };
}

function countGenerations(boxes: PersonBox[]): number {
    const rows = [
        ...new Set(boxes.map(b => Math.round((b.y + b.height / 2) / 40))),
    ].sort((a, b) => a - b);
    return rows.reduce(
        (n, r, i) => (i === 0 || r - rows[i - 1] > 1 ? n + 1 : n),
        0,
    );
}

/**
 * Drives OPX (unmodified, vendored) in headless Chromium.
 *
 * All state below (browser, pages, queue, idle timer) is intentionally PROCESS-LOCAL: it
 * describes the Chromium child owned by THIS daemon process, not shared application state.
 * Another worker/daemon runs its own Chromium; nothing here must be visible across processes.
 */
export class OpxRenderer {
    private browser?: Browser;
    private server?: StaticServer;
    private launching?: Promise<void>;
    private closing?: Promise<void>;
    private slots: Slot[] = [];
    private waiters: Array<(slot: Slot) => void> = [];
    private pending = 0;
    private idleTimer?: NodeJS.Timeout;
    private launches = 0;
    private peakPages = 0;

    constructor(
        readonly config: RendererConfig = configFromEnv(),
        private readonly installer: BrowserEnsurer = createBrowserInstaller(),
    ) {}

    /** Kicks off the browser install in the background (non-blocking); failures surface on the next render. */
    prepare(): void {
        if (this.config.chromiumPath) return;
        this.installer
            .ensure()
            .catch((e: unknown) =>
                console.error(`pedigree-mcp: ${(e as Error).message}`),
            );
    }

    stats(): RendererStats {
        return {
            browserRunning: this.browser !== undefined,
            pages: this.slots.filter(s => s.page).length,
            busyPages: this.slots.filter(s => s.busy).length,
            queued: this.waiters.length,
            launches: this.launches,
            peakPages: this.peakPages,
        };
    }

    async render(req: RenderRequest): Promise<RenderOutput> {
        this.pending++;
        this.cancelIdle();
        try {
            const slot = await this.acquire();
            let broken = false;
            try {
                await slot.ready;
                if (!slot.page) await this.openPage(slot);
                const raw = await this.withTimeout(
                    this.runOnPage(slot.page!, req),
                );
                return this.toOutput(raw, req);
            } catch (e) {
                broken =
                    e instanceof PedigreeError ? e.code === 'timeout' : true;
                throw e instanceof PedigreeError
                    ? e
                    : new PedigreeError(
                          'render_failed',
                          `Rendering failed: ${(e as Error).message}`,
                      );
            } finally {
                this.release(slot, broken);
            }
        } finally {
            this.pending--;
            if (this.pending === 0) this.scheduleIdle();
        }
    }

    async close(): Promise<void> {
        this.cancelIdle();
        await this.teardown();
    }

    private async runOnPage(
        page: Page,
        req: RenderRequest,
    ): Promise<PageRenderResult> {
        return page.evaluate(renderInPage, {
            xml: req.xml,
            format: req.format,
            dpi: req.dpi,
            legend: req.legend,
            maxDimension: req.maxDimension,
        });
    }

    private toOutput(raw: PageRenderResult, req: RenderRequest): RenderOutput {
        if (raw.errors.length) throw mapOpxError(raw.errors.join(' | '));
        const base = {
            individualCount: raw.personBoxes.length,
            generationCount: countGenerations(raw.personBoxes),
            personBoxes: raw.personBoxes,
        };
        if (req.format === 'svg') {
            if (!raw.svg)
                throw new PedigreeError(
                    'render_failed',
                    'OPX produced no SVG for this pedigree.',
                );
            const scaled = scaleSvg(raw.svg, req.maxDimension);
            return {
                format: 'svg',
                svg: scaled.svg,
                width: scaled.width,
                height: scaled.height,
                ...base,
            };
        }
        if (!raw.png)
            throw new PedigreeError(
                'render_failed',
                'OPX produced no PNG for this pedigree.',
            );
        const png = Buffer.from(raw.png, 'base64');
        return { format: 'png', png, ...pngSize(png), ...base };
    }

    private async withTimeout<T>(work: Promise<T>): Promise<T> {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(
                () =>
                    reject(
                        new PedigreeError(
                            'timeout',
                            `Rendering exceeded ${Math.round(this.config.renderTimeoutMs / 1000)}s. The pedigree is probably too large: split it, or drop unneeded relatives and retry.`,
                        ),
                    ),
                this.config.renderTimeoutMs,
            );
        });
        work.catch(() => undefined);
        try {
            return await Promise.race([work, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    private async acquire(): Promise<Slot> {
        await this.ensureBrowser();
        const free = this.slots.find(s => !s.busy);
        if (free) {
            free.busy = true;
            return free;
        }
        if (this.slots.length < this.config.maxPages) {
            const slot: Slot = { busy: true, ready: Promise.resolve() };
            this.slots.push(slot);
            return slot;
        }
        return new Promise<Slot>(resolve => this.waiters.push(resolve));
    }

    private release(slot: Slot, broken: boolean): void {
        slot.ready = broken ? this.discardPage(slot) : this.reloadPage(slot);
        const next = this.waiters.shift();
        if (next) next(slot);
        else slot.busy = false;
    }

    private async ensureBrowser(): Promise<void> {
        if (this.closing) await this.closing;
        if (this.browser) return;
        this.launching ??= this.launch().finally(() => {
            this.launching = undefined;
        });
        await this.launching;
    }

    private async launch(): Promise<void> {
        if (!this.config.chromiumPath) {
            try {
                await this.withTimeout(this.installer.ensure());
            } catch (e) {
                if (e instanceof PedigreeError) throw e;
                throw new PedigreeError(
                    'render_failed',
                    `Chromium is not installed and the automatic install failed (${(e as Error).message}). It will be retried on the next call; otherwise install it with "node node_modules/playwright-core/cli.js install chromium-headless-shell" or set PEDIGREE_CHROMIUM_PATH.`,
                );
            }
        }
        this.server = await startStaticServer(this.config.opxRoot);
        try {
            const browser = await chromium.launch({
                args: this.config.launchArgs,
                ...(this.config.chromiumPath && {
                    executablePath: this.config.chromiumPath,
                }),
            });
            browser.on('disconnected', () => {
                if (this.browser === browser) void this.teardown();
            });
            this.browser = browser;
            this.launches++;
        } catch (e) {
            await this.server.close();
            this.server = undefined;
            throw new PedigreeError(
                'render_failed',
                `Could not start Chromium (${(e as Error).message.split('\n')[0]}). On the server, run scripts/provision-mcp-browsers.sh or set PEDIGREE_CHROMIUM_PATH.`,
            );
        }
    }

    private async openPage(slot: Slot): Promise<void> {
        const browser = this.browser;
        if (!browser || !this.server)
            throw new PedigreeError(
                'render_failed',
                'Chromium is not running.',
            );
        const context = await browser.newContext({
            serviceWorkers: 'block',
            viewport: { width: 1600, height: 1200 },
        });
        const page = await context.newPage();
        await page.addInitScript(PAGE_INIT_SCRIPT);
        await page.goto(`http://127.0.0.1:${this.server.port}/index.html`);
        await page.waitForFunction(isEditorReady, null, { timeout: 30_000 });
        slot.context = context;
        slot.page = page;
        this.peakPages = Math.max(
            this.peakPages,
            this.slots.filter(s => s.page).length,
        );
    }

    /** OPX leaks graph/undo state between renders on a reused page, so each page is reloaded after every render. */
    private async reloadPage(slot: Slot): Promise<void> {
        const page = slot.page;
        if (!page) return;
        try {
            await page.reload();
            await page.waitForFunction(isEditorReady, null, {
                timeout: 30_000,
            });
        } catch {
            await this.discardPage(slot);
        }
    }

    private async discardPage(slot: Slot): Promise<void> {
        const context = slot.context;
        slot.page = undefined;
        slot.context = undefined;
        await context?.close().catch(() => undefined);
    }

    private cancelIdle(): void {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = undefined;
    }

    private scheduleIdle(): void {
        this.cancelIdle();
        if (!this.browser) return;
        this.idleTimer = setTimeout(() => {
            if (this.pending === 0) void this.teardown();
        }, this.config.idleMs);
        this.idleTimer.unref();
    }

    private teardown(): Promise<void> {
        this.closing ??= (async () => {
            const browser = this.browser;
            const server = this.server;
            this.browser = undefined;
            this.server = undefined;
            this.slots = [];
            await browser?.close().catch(() => undefined);
            await server?.close();
        })().finally(() => {
            this.closing = undefined;
        });
        return this.closing;
    }
}
