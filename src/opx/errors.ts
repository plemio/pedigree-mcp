export type PedigreeErrorCode =
    | 'invalid_input'
    | 'invalid_xml'
    | 'disconnected'
    | 'import_failed'
    | 'timeout'
    | 'installing'
    | 'busy'
    | 'cancelled'
    | 'shutting_down'
    | 'render_failed';

/** An error whose message is written for the LLM: it says what is wrong and how to fix it. */
export class PedigreeError extends Error {
    constructor(
        readonly code: PedigreeErrorCode,
        message: string,
    ) {
        super(message);
        this.name = 'PedigreeError';
    }
}

const DOC_HINT =
    'Call get_pedigree_documentation for the expected format (every person needs an <indi>, every parent/child link a <fam>).';

/** Turns raw OPX alert / exception text into an actionable PedigreeError. */
export function mapOpxError(raw: string): PedigreeError {
    const text = raw.trim();
    if (/disconnected component/i.test(text))
        return new PedigreeError(
            'disconnected',
            `OPX rejected the pedigree: some individuals are not connected to the proband (disconnected component). Every <indi> must appear in a <fam> (as male, female or child) and all families must form ONE connected graph reachable from the proband. Link relatives through their parents/partners, adding anonymous placeholder individuals for unknown intermediate relatives. ${DOC_HINT}`,
        );
    const syntax =
        /error on line (\d+) at column (\d+): ([^\n]*?)(?=\s*Below is|\n|$)/i.exec(
            text,
        );
    if (syntax)
        return new PedigreeError(
            'invalid_xml',
            `The XML is not well-formed (line ${syntax[1]} at column ${syntax[2]}: ${syntax[3]}). Provide one complete OPX/Invitae document with a <tree> root, all <indi> elements first and <fam> elements after. ${DOC_HINT}`,
        );
    if (/no individuals found|invalid xml|not well-formed/i.test(text))
        return new PedigreeError(
            'invalid_xml',
            `OPX found no individuals in the XML. Provide an OPX/Invitae document with a <tree> root containing at least one <indi>, followed by <fam> elements. ${DOC_HINT}`,
        );
    if (/two in-edges/i.test(text))
        return new PedigreeError(
            'import_failed',
            `A person is listed as child of more than one <fam>. Each <indi> may be a <child> of exactly one <fam> (their biological parents); a person can be a parent (<male>/<female>) in any number of families. Remove the duplicate <child> entry. ${DOC_HINT}`,
        );
    return new PedigreeError(
        'import_failed',
        `OPX could not import the pedigree: ${text.slice(0, 400)}. ${DOC_HINT}`,
    );
}
