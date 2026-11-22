import { describe, it, expect } from 'vitest';
import { mapOpxError, PedigreeError } from '../src/opx/errors.js';

describe('mapOpxError', () => {
    it('maps the disconnected component assertion to linking guidance', () => {
        const e = mapOpxError(
            'Error importing pedigree: Assertion failed: disconnected component detected',
        );
        expect(e).toBeInstanceOf(PedigreeError);
        expect(e.code).toBe('disconnected');
        expect(e.message).toMatch(/not connected to the proband/);
        expect(e.message).toMatch(/placeholder/);
    });

    it('extracts line and column from XML syntax errors', () => {
        const e = mapOpxError(
            "Error importing pedigree: Unable to import pedigree: invalid XML - This page contains the following errors:error on line 1 at column 12: Couldn't find end of Start Tag indi\nBelow is a rendering of the page up to the first error.",
        );
        expect(e.code).toBe('invalid_xml');
        expect(e.message).toContain('line 1 at column 12');
        expect(e.message).not.toContain('Below is a rendering');
    });

    it('explains an empty pedigree', () => {
        const e = mapOpxError(
            'Error importing pedigree: Unable to import pedigree: no individuals found in XML',
        );
        expect(e.code).toBe('invalid_xml');
        expect(e.message).toMatch(/<indi>/);
    });

    it('explains a person listed as child of two families', () => {
        const e = mapOpxError(
            "Error importing pedigree: Assertion failed: person nodes can't have two in-edges as people are produced by a single pregnancy (failed for [id: 0, name: <X>, type: PERSON])",
        );
        expect(e.code).toBe('import_failed');
        expect(e.message).toMatch(/child of more than one <fam>/);
    });

    it('falls back to a generic but actionable import error', () => {
        const e = mapOpxError('boom');
        expect(e.code).toBe('import_failed');
        expect(e.message).toContain('boom');
        expect(e.message).toContain('get_pedigree_documentation');
    });
});
