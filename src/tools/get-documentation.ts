import { readFileSync } from 'node:fs';

const JSON_FORMAT = `# Pedigree generator

Two ways to describe a family. Provide EXACTLY ONE of them to generate_pedigree.

1. **dataset** (JSON, simplest): array of individuals, linked by name. Layout, symbols and colours are drawn by the open-pedigree-xml (OPX) engine.
2. **xml** (OPX/Invitae XML, full control): see the OPX reference further below. Use it when you need something the JSON cannot express, or to re-render XML you edited. When you send JSON, the tool also returns the generated OPX XML so you can edit it and send it back through "xml".

The result is a PNG (default) or SVG (format: "svg"). dpi (150/300/600) and max_dimension (longest side, default 2048) control the image size.

## JSON format

Each individual: \`name\` (unique, referenced by others), \`sex\` ("M" | "F" | "U"). Everything else is optional.

- Links: \`mother\` / \`father\` = the name of the parent. Siblings share the same mother AND father. Several unions (serial marriages, half-siblings) are fine: just reference the right pair. A child with only one known parent is fine too (leave the other out).
- Founders (no known parents): \`top_level: true\` (informational) and no mother/father.
- OPX draws ONE connected family and nothing is inferred about kinship. A spouse/partner with no child in common must be declared with \`partners: ["name"]\` (symmetric; partners who share a child are linked through mother/father automatically). Anyone still unconnected to the proband's family is rejected with an error naming them: link them via mother/father/partners, or generate a separate pedigree.
- Labels: every individual is labelled with \`display_name\`, or \`name\` when absent; the diagnosis age of each condition is written under the person ("Breast cancer: 41").
- Demographics and flags: \`display_name\`, \`proband\` (index case, first one wins), \`age\`, \`yob\`, \`status\` (0 alive, 1 deceased; for a deceased person \`age\` is read as age at death, or \`yob\`+\`yod\`).
- Conditions: \`conditions: [{"name":"Breast cancer","age":42}]\`. Each distinct condition name gets its own colour (fill, legend, age at diagnosis). Several conditions split the symbol.
- Twins: same \`mztwin\` value (identical) or \`dztwin\` value (fraternal) on siblings sharing the same mother and father.
- Consanguinity: detected when the partners share an ancestor in the data; \`consanguinity_degree: "1st cousins"\` adds the stated relation.
- Adoption: \`noparents: true\` or \`adoption_type: "in"|"foster"\` (adopted into the family); \`adoption_type: "out"\` (placed for adoption).
- Other drawn indicators: \`carrier\` / \`obligate_carrier\`, \`pregnant\`, \`terminated\` (pregnancy loss; \`pregnancy_outcome\`: "miscarriage" | "stillbirth" | "induced_termination" | "ectopic"), \`divorced\` (the person's union is drawn as ended), \`ashkenazi: 1\`, \`gender\` (identity: M/F/NB/GNC/TM/TF) with \`sex\` as sex assigned at birth, \`art_type\` ("egg_donor" | "sperm_donor" | "embryo_donor" | "surrogate").
- Gene tests: \`{gene}_gene_test: {"type":"T","result":"P"|"N"}\` for ANY gene (brca1, brca2, palb2, atm, chek2, htt...). Positive = P, negative = N; untested ("-") is not drawn.
- Accepted but NOT drawn (OPX has no symbol): birth_order, generation, consultand, anticipation, infertility, no_children_by_choice, ectopic, gene_copy_number, relationship_type, terminated_age. They are reported as warnings.
- Deprecated and ignored: width, height, symbol_size, background, labels.

### Example

\`\`\`json
[
  {"name":"gf","sex":"M","status":1,"conditions":[{"name":"Heart disease","age":72}]},
  {"name":"gm","sex":"F","status":1,"conditions":[{"name":"Breast cancer","age":67},{"name":"Ovarian cancer","age":63}]},
  {"name":"f","sex":"M","mother":"gm","father":"gf","age":56,"carrier":true},
  {"name":"aunt","sex":"F","mother":"gm","father":"gf","age":58},
  {"name":"m","sex":"F","conditions":[{"name":"Breast cancer","age":55}],"age":63,"brca1_gene_test":{"type":"T","result":"P"}},
  {"name":"ana","display_name":"Ana","sex":"F","mother":"m","father":"f","proband":true,"age":25}
]
\`\`\`

(\`m\` has no parents in the data: she is connected to the family through her child.)

---

# OPX / Invitae XML reference (parameter "xml")

`;

export function getDocumentation(): string {
    const instructions = readFileSync(
        new URL('../../vendor/opx/LLMInstructions.md', import.meta.url),
        'utf8',
    );
    return JSON_FORMAT + instructions;
}
