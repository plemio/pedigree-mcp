import { z } from 'zod';

const GeneTestSchema = z.object({
    type: z.enum(['-', 'S', 'T']),
    result: z.enum(['-', 'P', 'N']),
});

const ConditionSchema = z.object({
    name: z
        .string()
        .describe(
            'Condition/disease name (free text): "Breast cancer", "Huntington\'s disease", "Type 2 diabetes"',
        ),
    age: z.number().optional().describe('Age at diagnosis/onset'),
});

export const IndividualSchema = z
    .object({
        name: z
            .string()
            .describe(
                'Unique identifier, referenced by other individuals as mother/father',
            ),
        sex: z.enum(['M', 'F', 'U']).describe('M=male, F=female, U=unknown'),
        display_name: z
            .string()
            .optional()
            .describe('Label drawn under the symbol'),
        top_level: z
            .boolean()
            .optional()
            .describe('Founder with no known parents (informational)'),
        proband: z.boolean().optional().describe('True for the index case'),
        mother: z
            .string()
            .optional()
            .describe(
                'name of the mother. Siblings share the same mother/father',
            ),
        father: z
            .string()
            .optional()
            .describe(
                'name of the father. Siblings share the same mother/father',
            ),
        age: z
            .number()
            .optional()
            .describe('Current age (age at death if deceased)'),
        yob: z.number().optional().describe('Year of birth'),
        status: z.number().optional().describe('0=alive, 1=deceased'),
        mztwin: z
            .string()
            .optional()
            .describe(
                'Monozygotic twin marker (same value + same parents = identical twins)',
            ),
        dztwin: z
            .string()
            .optional()
            .describe(
                'Dizygotic twin marker (same value + same parents = fraternal twins)',
            ),
        ashkenazi: z.number().optional().describe('0=no, 1=Ashkenazi ancestry'),
        noparents: z
            .boolean()
            .optional()
            .describe(
                'Adopted into the family (dashed line, adoption brackets)',
            ),
        conditions: z
            .array(ConditionSchema)
            .optional()
            .describe(
                'Diseases of the person: each distinct condition gets its own colour in the fill and the legend',
            ),
        carrier: z
            .boolean()
            .optional()
            .describe('Carrier status (dot in the symbol)'),
        pregnant: z
            .boolean()
            .optional()
            .describe('Current pregnancy (drawn as a pregnancy symbol)'),
        terminated: z
            .boolean()
            .optional()
            .describe(
                'Pregnancy loss only (miscarriage, stillbirth, termination)',
            ),
        divorced: z
            .boolean()
            .optional()
            .describe(
                'Divorced/separated from the partner (hash marks on the union)',
            ),
        brca1_gene_test: GeneTestSchema.optional(),
        brca2_gene_test: GeneTestSchema.optional(),
        palb2_gene_test: GeneTestSchema.optional(),
        atm_gene_test: GeneTestSchema.optional(),
        chek2_gene_test: GeneTestSchema.optional(),
    })
    .passthrough();

export const GenerateSchema = {
    dataset: z
        .array(IndividualSchema)
        .optional()
        .describe(
            'Family members as JSON (simple format, see get_pedigree_documentation). Provide EITHER dataset OR xml.',
        ),
    xml: z
        .string()
        .optional()
        .describe(
            'A complete OPX/Invitae pedigree XML document (the open-pedigree-xml format, see get_pedigree_documentation). Provide EITHER xml OR dataset. Use it for full control of the drawing or to re-render XML you edited.',
        ),
    format: z
        .enum(['png', 'svg'])
        .optional()
        .default('png')
        .describe('Output format: png (image, default) or svg (XML text)'),
    dpi: z
        .union([z.literal(150), z.literal(300), z.literal(600)])
        .optional()
        .default(150)
        .describe(
            'PNG resolution: 150 (default, readable and light), 300 or 600',
        ),
    max_dimension: z
        .number()
        .int()
        .min(400)
        .max(8000)
        .optional()
        .default(2048)
        .describe(
            'Longest image side in pixels (default 2048). Larger pedigrees are scaled down to this so a vision model can still read them; raise it for big pedigrees you need to zoom into.',
        ),
    legend: z
        .boolean()
        .optional()
        .default(true)
        .describe('Draw the condition legend (default true)'),
    width: z
        .number()
        .optional()
        .describe(
            'Deprecated, ignored: the OPX engine sizes the drawing; use max_dimension',
        ),
    height: z
        .number()
        .optional()
        .describe(
            'Deprecated, ignored: the OPX engine sizes the drawing; use max_dimension',
        ),
    symbol_size: z.number().optional().describe('Deprecated, ignored'),
    background: z
        .string()
        .optional()
        .describe('Deprecated, ignored (white background)'),
    labels: z
        .array(z.enum(['age', 'yob']))
        .optional()
        .describe('Deprecated, ignored: age is drawn when known'),
};
