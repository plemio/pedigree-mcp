import { describe, it, expect, afterEach } from 'vitest';
import { isEditorReady, missingEditorParts } from '../src/opx/page-script.js';

type Fake = Record<string, unknown>;
const setEditor = (editor: Fake | undefined): void => {
    (globalThis as unknown as { window: Fake }).window = { editor };
};
afterEach(() => {
    delete (globalThis as unknown as { window?: Fake }).window;
});

const full = (): Fake => ({
    getExportSelector: () => ({}),
    getSaveLoadEngine: () => ({}),
    getGraph: () => ({}),
    getView: () => ({}),
});

describe('isEditorReady (OPX initialises in stages)', () => {
    it('is false without an editor', () => {
        setEditor(undefined);
        expect(isEditorReady()).toBe(false);
    });

    it('is false while the save/load engine is not created yet (the flake: importing right after a reload)', () => {
        setEditor({ ...full(), getSaveLoadEngine: () => undefined });
        expect(isEditorReady()).toBe(false);
    });

    it('is false while the export selector, graph or view are not created yet', () => {
        for (const key of ['getExportSelector', 'getGraph', 'getView'])
            expect(
                (setEditor({ ...full(), [key]: () => undefined }),
                isEditorReady()),
            ).toBe(false);
    });

    it('is false (not throwing) when an accessor throws during initialisation', () => {
        setEditor({
            ...full(),
            getGraph: () => {
                throw new Error('not ready');
            },
        });
        expect(isEditorReady()).toBe(false);
    });

    it('is true once every part exists', () => {
        setEditor(full());
        expect(isEditorReady()).toBe(true);
    });
});

describe('missingEditorParts (diagnostics when OPX never finishes loading)', () => {
    it('names what is missing', () => {
        setEditor(undefined);
        expect(missingEditorParts()).toEqual(['editor']);
        setEditor({
            ...full(),
            getGraph: () => undefined,
            getView: () => undefined,
        });
        expect(missingEditorParts()).toEqual(['getGraph', 'getView']);
        setEditor({
            ...full(),
            getSaveLoadEngine: () => {
                throw new Error('x');
            },
        });
        expect(missingEditorParts()).toEqual(['getSaveLoadEngine']);
        setEditor(full());
        expect(missingEditorParts()).toEqual([]);
    });
});
