import { readFileSync } from 'node:fs';

const HEADER = `# Pedigree generator (open-pedigree-xml engine)

generate_pedigree draws a pedigree from ONE input: an OPX/Invitae XML document (the open-pedigree-xml format). You write the XML following the reference below; the OPX engine does all the layout and drawing (generations, partner lines, twins, consanguinity, legend).

How to call generate_pedigree:
- \`xml\` (required): the complete XML document. It is drawn exactly as written: nothing is added, inferred or corrected, so the XML must already be faithful and valid.
- \`format\`: "png" (image, default) or "svg" (text). \`dpi\` (150/300/600) and \`max_dimension\` (longest side in px, default 2048) size the image. \`legend\`: condition legend (default true).
- Before drawing, the XML is checked and every problem is returned as a tool error naming the offending ids: fix them and call again.
- An import error from OPX itself (for example "disconnected component") is returned the same way: connect every <indi> to the proband's family (see the Connectivity Rule).
- What you put in the XML is what is drawn: the name under a symbol is <first_name>, the text under it is <comments>, ages come from <age>, and each distinct condition gets its own colour in the fill and the legend.

The reference below is the OPX LLM guide for writing the XML. Ignore the parts addressed to a chat user (asking clarifying questions, how to present the XML in a code block): you call a tool and send the XML as the \`xml\` parameter.

---

`;

function trim(doc: string): string {
    const start = doc.indexOf('## Embedded XML Schema & Encoding Rules');
    const output = doc.indexOf('## Output Format');
    const reference = doc.indexOf('## Reference Interpretation Example');
    if (start < 0 || output < 0 || reference < 0 || output > reference)
        throw new Error(
            'vendor/opx/LLMInstructions.md changed shape: update the trimming in get-documentation.ts',
        );
    // Dropped: the chat-oriented role preamble and the "Output Format" section (code block / Paste XML dialog).
    return doc.slice(start, output) + doc.slice(reference);
}

export function getDocumentation(): string {
    const instructions = readFileSync(
        new URL('../../vendor/opx/LLMInstructions.md', import.meta.url),
        'utf8',
    );
    return HEADER + trim(instructions);
}
