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
import { blockExternalRequests } from './network-guard.js';
import { startStaticServer, type StaticServer } from './static-server.js';
import {
    PAGE_INIT_SCRIPT,
    isEditorReady,
    missingEditorParts,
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
    /** Browser generation this slot belongs to: a slot from a dead browser is never reused. */
    generation: number;
    /** Identifies the openPage call allowed to attach its page: a discarded slot invalidates it. */
    opening?: object;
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

interface Waiter {
    slot?: Slot;
    /** null = the browser went away while queued: acquire again. */
    resolve(slot: Slot | null): void;
}

type Phase = 'start' | 'queue' | 'render';

/** One request's budget: covers start-up/install, queue wait and render, and the client's cancellation. */
class Deadline {
    phase: Phase = 'start';
    private callbacks: Array<() => void> = [];
    private timer?: NodeJS.Timeout;
    private fired?: PedigreeError;
    private readonly failure: Promise<never>;

    constructor(
        ms: number,
        signal: AbortSignal | undefined,
        private readonly onTimeout: (phase: Phase) => PedigreeError,
    ) {
        let fire!: (e: PedigreeError) => void;
        this.failure = new Promise<never>((_, reject) => (fire = reject));
        this.failure.catch(() => undefined);
        const trigger = (e: PedigreeError): void => {
            if (this.fired) return;
            this.fired = e;
            for (const cb of this.callbacks.splice(0)) cb();
            fire(e);
        };
        this.timer = setTimeout(() => trigger(this.onTimeout(this.phase)), ms);
        const abort = (): void =>
            trigger(
                new PedigreeError(
                    'cancelled',
                    'Request cancelled by the client.',
                ),
            );
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
        this.dispose = () => {
            clearTimeout(this.timer);
            signal?.removeEventListener('abort', abort);
        };
    }

    dispose: () => void;
    get hasFired(): boolean {
        return this.fired !== undefined;
    }
    onFire(cb: () => void): void {
        if (this.fired) cb();
        else this.callbacks.push(cb);
    }
    race<T>(work: Promise<T>): Promise<T> {
        work.catch(() => undefined);
        return Promise.race([work, this.failure]);
    }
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
    private waiters: Waiter[] = [];
    private generation = 0;
    private closed = false;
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

    async render(
        req: RenderRequest,
        opts: { signal?: AbortSignal } = {},
    ): Promise<RenderOutput> {
        this.pending++;
        this.cancelIdle();
        const deadline = new Deadline(
            this.config.renderTimeoutMs,
            opts.signal,
            phase => this.timeoutError(phase),
        );
        try {
            for (let attempt = 1; ; attempt++) {
                const generation = this.generation;
                try {
                    return await this.attempt(req, deadline);
                } catch (e) {
                    // The browser died under us (crash/kill): one transparent retry on a fresh browser.
                    const crashed =
                        generation !== this.generation &&
                        !deadline.hasFired &&
                        !(
                            e instanceof PedigreeError &&
                            e.code !== 'render_failed'
                        );
                    if (crashed && attempt < 2) continue;
                    throw e;
                }
            }
        } finally {
            deadline.dispose();
            this.pending--;
            if (this.pending === 0) this.scheduleIdle();
        }
    }

    private timeoutError(phase: Phase): PedigreeError {
        const s = Math.round(this.config.renderTimeoutMs / 1000);
        if (phase === 'start')
            return new PedigreeError(
                'installing',
                `The renderer is still starting up (on first use the Chromium browser is installed, which takes a minute or two). Retry in about a minute; this is not a problem with your pedigree.`,
            );
        if (phase === 'queue')
            return new PedigreeError(
                'busy',
                `The renderer is busy: this request waited ${s}s in the queue behind other pedigrees. Retry shortly; this is not a problem with your pedigree.`,
            );
        return new PedigreeError(
            'timeout',
            `Rendering exceeded ${s}s. The pedigree is probably too large: split it, or drop unneeded relatives and retry.`,
        );
    }

    private async attempt(
        req: RenderRequest,
        deadline: Deadline,
    ): Promise<RenderOutput> {
        const slot = await this.acquire(deadline);
        let broken = false;
        try {
            deadline.phase = 'render';
            await deadline.race(slot.ready);
            if (!slot.page) await deadline.race(this.openPage(slot));
            const raw = await deadline.race(this.runOnPage(slot.page!, req));
            return this.toOutput(raw, req);
        } catch (e) {
            broken =
                !(e instanceof PedigreeError) ||
                e.code === 'timeout' ||
                e.code === 'cancelled';
            throw e instanceof PedigreeError
                ? e
                : new PedigreeError(
                      'render_failed',
                      `Rendering failed: ${(e as Error).message}`,
                  );
        } finally {
            this.release(slot, broken);
        }
    }

    async close(): Promise<void> {
        this.closed = true;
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

    private async acquire(deadline: Deadline): Promise<Slot> {
        for (;;) {
            deadline.phase = 'start';
            await deadline.race(this.ensureBrowser());
            deadline.phase = 'queue';
            const free = this.slots.find(s => !s.busy);
            if (free) {
                free.busy = true;
                return free;
            }
            if (this.slots.length < this.config.maxPages) {
                const slot: Slot = {
                    generation: this.generation,
                    busy: true,
                    ready: Promise.resolve(),
                };
                this.slots.push(slot);
                return slot;
            }
            let notify!: (slot: Slot | null) => void;
            const handoff = new Promise<Slot | null>(r => (notify = r));
            const waiter: Waiter = {
                resolve: slot => {
                    waiter.slot = slot ?? undefined;
                    notify(slot);
                },
            };
            this.waiters.push(waiter);
            // Removed synchronously when the request times out or is cancelled, so a slot is never handed to a dead request.
            deadline.onFire(() => {
                const at = this.waiters.indexOf(waiter);
                if (at >= 0) this.waiters.splice(at, 1);
            });
            try {
                const slot = await deadline.race(handoff);
                if (slot) return slot;
            } catch (e) {
                if (waiter.slot) this.release(waiter.slot, false);
                throw e;
            }
        }
    }

    private release(slot: Slot, broken: boolean): void {
        if (slot.generation !== this.generation) return;
        slot.ready = broken ? this.discardPage(slot) : this.reloadPage(slot);
        const next = this.waiters.shift();
        if (next) next.resolve(slot);
        else slot.busy = false;
    }

    private async ensureBrowser(): Promise<void> {
        if (this.closed)
            throw new PedigreeError(
                'shutting_down',
                'The server is shutting down; retry on the next instance.',
            );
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
                await this.installer.ensure();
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
                // The daemon owns shutdown (it drains in-flight renders first); Chromium exits on its own when our pipe closes.
                handleSIGINT: false,
                handleSIGTERM: false,
                handleSIGHUP: false,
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
                `Could not start Chromium (${(e as Error).message.split('\n')[0]}). The browser is installed automatically on first start unless PEDIGREE_SKIP_BROWSER_INSTALL=1; to install it by hand run \"node node_modules/playwright-core/cli.js install chromium-headless-shell\" in the server directory, or point PEDIGREE_CHROMIUM_PATH at a Chromium executable.`,
            );
        }
    }

    /** Waits for OPX to finish building its editor; a stall is reported with what is missing and the page's own errors. */
    private async waitForEditor(
        page: Page,
        pageErrors: string[],
    ): Promise<void> {
        try {
            await page.waitForFunction(isEditorReady, null, {
                timeout: 30_000,
            });
        } catch (e) {
            const missing = await page
                .evaluate(missingEditorParts)
                .catch((): string[] => ['(page unreachable)']);
            throw new Error(
                `OPX did not finish loading within 30s (missing: ${missing.join(', ') || 'nothing'}; page errors: ${pageErrors.slice(0, 3).join(' | ') || 'none'}; ${(e as Error).message.split('\n')[0]})`,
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
        const token = {};
        slot.opening = token;
        const context = await browser.newContext({
            serviceWorkers: 'block',
            viewport: { width: 1600, height: 1200 },
        });
        try {
            await blockExternalRequests(
                context,
                `http://127.0.0.1:${this.server.port}`,
                url =>
                    console.error(
                        `pedigree-mcp: blocked external request from OPX: ${url}`,
                    ),
            );
            const pageErrors: string[] = [];
            const page = await context.newPage();
            page.on('pageerror', e => pageErrors.push(String(e).slice(0, 200)));
            await page.addInitScript(PAGE_INIT_SCRIPT);
            await page.goto(`http://127.0.0.1:${this.server.port}/index.html`);
            await this.waitForEditor(page, pageErrors);
            if (slot.opening !== token)
                throw new Error(
                    'abandoned (the request that opened this page is gone)',
                );
            slot.context = context;
            slot.page = page;
        } catch (e) {
            await context.close().catch(() => undefined);
            throw e;
        }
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
            await this.waitForEditor(page, []);
        } catch {
            await this.discardPage(slot);
        }
    }

    private async discardPage(slot: Slot): Promise<void> {
        const context = slot.context;
        slot.opening = undefined;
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
            this.generation++;
            for (const w of this.waiters.splice(0)) w.resolve(null);
            await browser?.close().catch(() => undefined);
            await server?.close();
        })().finally(() => {
            this.closing = undefined;
        });
        return this.closing;
    }
}
