import { z } from 'zod';

export const GenerateSchema = {
    xml: z
        .string()
        .min(1)
        .describe(
            'A complete OPX/Invitae pedigree XML document: <tree> root, one <indi> per person, then the <fam> elements. The format and its rules are in get_pedigree_documentation (call it first).',
        ),
    format: z
        .enum(['png', 'svg'])
        .optional()
        .default('png')
        .describe('Output format: png (image, default) or svg (XML text)'),
    // Not a union of literals: that publishes a numeric `enum`, which Gemini
    // rejects (function_declarations … enum must be TYPE_STRING) and so makes
    // the whole tool unusable on a Gemini thread. The three values are
    // enforced here and stated in the description instead.
    dpi: z
        .number()
        .int()
        .min(150)
        .max(600)
        .refine((value) => value === 150 || value === 300 || value === 600, {
            message: 'dpi must be 150, 300 or 600',
        })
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
};
