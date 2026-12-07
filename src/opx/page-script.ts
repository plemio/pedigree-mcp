/**
 * Code executed INSIDE the OPX page (serialised by Playwright). It only drives OPX's own
 * import and export entry points; it never lays anything out itself.
 */

export interface PageRenderRequest {
    xml: string;
    format: 'png' | 'svg';
    dpi: number;
    legend: boolean;
    maxDimension: number;
}

export interface PersonBox {
    id: number;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface PageRenderResult {
    errors: string[];
    svg: string | null;
    png: string | null;
    personBoxes: PersonBox[];
}

interface Box {
    x: number;
    y: number;
    x2: number;
    y2: number;
}
interface ExportSelector {
    show(): void;
    _onExportStarted(svg: boolean): void;
}
interface OpxEditor {
    getSaveLoadEngine(): {
        createGraphFromImportData(
            xml: string,
            type: string,
            options: object,
            a: boolean,
            b: boolean,
        ): void;
    };
    getExportSelector(): ExportSelector;
    getGraph(): {
        _getAllPersonsOfGenders(genders: string[]): number[];
        isPlaceholder(id: number): boolean;
        isVirtualDummyChild(id: number): boolean;
        isVirtualParent(id: number): boolean;
    };
    getView(): {
        getNode(
            id: number,
        ):
            | { getGraphics(): { getGenderShape(): { getBBox(): Box } } }
            | undefined;
    };
}
interface OpxWindow {
    editor: OpxEditor;
    __alerts: string[];
    __clip: string | null;
    saveAs: (blob: Blob) => void;
}

export const PAGE_INIT_SCRIPT = `
  window.__name = (f) => f;
  window.__alerts = [];
  window.alert = (m) => { window.__alerts.push(String(m)); };
  window.confirm = () => true;
  window.prompt = () => null;
  window.onbeforeunload = null;
  window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);
  try { localStorage.clear(); sessionStorage.clear(); } catch (e) {}
  // OPX's own label preference (same key its Label options dialog writes): draw each condition name with its diagnosis age ("dx 45y"), as LLMInstructions describes.
  try { localStorage.setItem('openpedigree_label_options_v2', JSON.stringify({ showDisorders: true })); } catch (e) {}
  window.__clip = null;
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__clip = t; return Promise.resolve(); } }, configurable: true }); } catch (e) {}
`;

export async function renderInPage(
    req: PageRenderRequest,
): Promise<PageRenderResult> {
    const w = window as unknown as OpxWindow;
    w.__alerts.length = 0;
    w.__clip = null;
    const fail = (errors: string[]): PageRenderResult => ({
        errors,
        svg: null,
        png: null,
        personBoxes: [],
    });

    try {
        w.editor.getSaveLoadEngine().createGraphFromImportData(
            req.xml,
            'invitae',
            {
                markEvaluated: false,
                externalIdMark: true,
                acceptUnknownPhenotypes: true,
            },
            true,
            true,
        );
    } catch (e) {
        return fail([String(e)]);
    }
    if (w.__alerts.length) return fail(w.__alerts.slice());
    // OPX draws its overlay (e.g. the degree of consanguinity) on a short timer after the import.
    await new Promise(resolve => setTimeout(resolve, 150));

    const view = w.editor.getView();
    const personBoxes: PersonBox[] = [];
    const graph = w.editor.getGraph();
    for (const id of graph._getAllPersonsOfGenders(['m', 'f', 'u'])) {
        if (
            graph.isPlaceholder(id) ||
            graph.isVirtualDummyChild(id) ||
            graph.isVirtualParent(id)
        )
            continue;
        const node = view.getNode(id);
        if (!node) continue;
        const b = node.getGraphics().getGenderShape().getBBox();
        personBoxes.push({
            id,
            x: b.x,
            y: b.y,
            width: b.x2 - b.x,
            height: b.y2 - b.y,
        });
    }

    const sel = w.editor.getExportSelector();
    sel.show();
    const setRadio = (name: string, value: string): void => {
        const e = document.querySelector<HTMLInputElement>(
            `input[name="${name}"][value="${value}"]`,
        );
        if (e) e.checked = true;
    };
    const setCheckbox = (name: string, v: boolean): void => {
        const e = document.querySelector<HTMLInputElement>(
            `input[type=checkbox][name="${name}"]`,
        );
        if (e) e.checked = v;
    };
    setCheckbox('svg-include-legend', req.legend);
    setCheckbox('svg-black-white', false);
    setCheckbox('png-transparent', false);

    if (req.format === 'svg') {
        setRadio('export-type', 'svg');
        sel._onExportStarted(true);
        return {
            errors: w.__alerts.slice(),
            svg: w.__clip,
            png: null,
            personBoxes,
        };
    }

    setRadio('export-type', 'png');
    const dpi = document.querySelector<HTMLSelectElement>(
        'select[name="png-dpi"]',
    );
    if (dpi) dpi.value = String(req.dpi);
    let blob = await new Promise<Blob>((resolve, reject) => {
        w.saveAs = resolve;
        setTimeout(
            () => reject(new Error('OPX PNG export produced no file')),
            60000,
        );
        sel._onExportStarted(false);
    });

    const bitmap = await createImageBitmap(blob);
    const longest = Math.max(bitmap.width, bitmap.height);
    if (longest > req.maxDimension) {
        const scale = req.maxDimension / longest;
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(bitmap, 0, 0, width, height);
            blob = await canvas.convertToBlob({ type: 'image/png' });
        }
    }
    bitmap.close();

    const png = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
            resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
    return { errors: w.__alerts.slice(), svg: null, png, personBoxes };
}

/*
 * Both functions below are serialised by Playwright and run INSIDE the page, so each must be self-contained:
 * no references to anything declared outside it.
 */

/** The editor parts that do not exist yet (or throw): used to explain a load that never completes. */
export function missingEditorParts(): string[] {
    const editor = (
        window as unknown as {
            editor?: Record<string, (() => unknown) | undefined>;
        }
    ).editor;
    if (!editor) return ['editor'];
    return [
        'getSaveLoadEngine',
        'getExportSelector',
        'getGraph',
        'getView',
    ].filter(part => {
        try {
            return typeof editor[part] !== 'function' || !editor[part]!();
        } catch {
            return true;
        }
    });
}

/**
 * OPX builds its editor in stages: `window.editor` and `getExportSelector` exist before the save/load engine,
 * graph and view do, so a render started right after a (re)load could hit `undefined.createGraphFromImportData`.
 * Ready means every part the render touches exists (same test as missingEditorParts, inlined for the page).
 */
export function isEditorReady(): boolean {
    const editor = (
        window as unknown as {
            editor?: Record<string, (() => unknown) | undefined>;
        }
    ).editor;
    if (!editor) return false;
    try {
        return [
            'getSaveLoadEngine',
            'getExportSelector',
            'getGraph',
            'getView',
        ].every(
            part => typeof editor[part] === 'function' && !!editor[part]!(),
        );
    } catch {
        return false;
    }
}
