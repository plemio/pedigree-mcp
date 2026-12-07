import { readFileSync } from 'node:fs';

const HEADER = `# Pedigree generator (open-pedigree-xml engine)

generate_pedigree draws a pedigree from ONE input: an OPX/Invitae XML document (the open-pedigree-xml format). You write the XML following the reference below; the OPX engine does all the layout and drawing (generations, partner lines, twins, consanguinity, legend).

How to call generate_pedigree:
- \`xml\` (required): the complete XML document. It is drawn exactly as written: nothing is added, inferred or corrected, so the XML must already be faithful and valid.
- \`format\`: "png" (image, default) or "svg" (text). \`dpi\` (150/300/600) and \`max_dimension\` (longest side in px, default 2048) size the image. \`legend\`: condition legend (default true).
- Before drawing, the XML is checked and every problem is returned as a tool error naming the offending ids: fix them and call again.
- An import error from OPX itself (for example "disconnected component") is returned the same way: connect every <indi> to the proband's family (see the Connectivity Rule).
- What you put in the XML is what is drawn: the name under a symbol is <first_name>, the text under it is <comments>, ages come from <age>, and each distinct condition gets its own colour in the fill and the legend.

Notes from the pinned OPX importer (they complete the reference below):
- Pregnancy outcomes are individuals too, with their own symbol: \`<status value="3"/>\` = aborted (induced termination), \`<status value="5"/>\` = miscarriage (spontaneous loss), a NAMED \`<status value="7"/>\` = stillbirth (labelled SB), and \`<fetus value="1"/>\` = an ongoing pregnancy (drawn as an unborn "P"). OPX itself writes \`<gender value="-2"/>\` for 3 and 5; on import any gender other than 0 or 1 is read as unknown sex, so \`<gender value="2"/>\` is fine.
- Childless / infertile couples: an UNNAMED child (empty first_name and last_name) with \`<status value="7"/>\` (childless) or \`<status value="6"/>\` (infertile), listed as a \`<child>\` of the couple's \`<fam>\`, marks the couple instead of adding a person; its \`<comments>\` is the reason. A \`<fam>\` with two parents and no children at all is an ordinary couple without recorded children.
- Each condition is drawn under the person as its name plus the diagnosis age from \`atdiag\` (e.g. "Breast cancer dx 45y"). \`onset\` is stored but not drawn. Put the age ONLY in \`atdiag\`: do not repeat the condition or its age in \`<comments>\`.

Consanguinity: check the degree before drawing.
- NEVER list both partners of a couple as <child> of the same <fam> (or give them a common parent): that draws brother and sister.
- First cousins are not siblings: their parents are siblings. When the history says which relatives link them: the shared grandparents' <fam> has two children A and B (A and B are the siblings); A and A's partner have cousin 1; B and B's partner have cousin 2; the <fam> of cousin 1 and cousin 2 has consanguinity="1".
- When it only says the partners are first cousins (the usual case), draw NO shared ancestors: set consanguinity="1" relation_degree="1st cousins" on their <fam>.
- Only for a union the history really describes as between siblings (or half-siblings): consanguinity="1" with relation_degree="siblings" (or "half-siblings").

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
