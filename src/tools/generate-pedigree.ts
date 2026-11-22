import { checkOpxXml, type XmlIssue } from '../opx/xml-check.js';
import { PedigreeError } from '../opx/errors.js';
import type { OpxRenderer } from '../opx/renderer.js';

export interface GeneratePedigreeInput {
    xml: string;
    format?: 'png' | 'svg';
    dpi?: 150 | 300 | 600;
    max_dimension?: number;
    legend?: boolean;
}

export type ToolContent =
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mimeType: 'image/png' };

export interface ToolResult {
    [key: string]: unknown;
    content: ToolContent[];
    isError?: true;
}

export function errorResult(message: string): ToolResult {
    return { isError: true, content: [{ type: 'text', text: message }] };
}

function describeIssues(issues: XmlIssue[]): string {
    const list = issues.map(i => `- ${i.message}`).join('\n');
    return `The XML cannot be drawn faithfully: ${issues.length} problem${issues.length > 1 ? 's' : ''} found before drawing. Fix them and call generate_pedigree again (get_pedigree_documentation has the rules).\n${list}`;
}

export async function generatePedigree(
    input: GeneratePedigreeInput,
    renderer: OpxRenderer,
    opts: { signal?: AbortSignal } = {},
): Promise<ToolResult> {
    const issues = checkOpxXml(input.xml);
    if (issues.length) return errorResult(describeIssues(issues));
    try {
        const format = input.format ?? 'png';
        const out = await renderer.render(
            {
                xml: input.xml,
                format,
                dpi: input.dpi ?? 150,
                legend: input.legend ?? true,
                maxDimension: input.max_dimension ?? 2048,
            },
            opts,
        );
        const summary =
            `Pedigree generated successfully (${format.toUpperCase()} format)!\n` +
            `Individuals: ${out.individualCount}\nGenerations: ${out.generationCount}\nDimensions: ${Math.round(out.width)}x${Math.round(out.height)}px`;
        const content: ToolContent[] = [{ type: 'text', text: summary }];
        if (out.format === 'svg')
            content.push({ type: 'text', text: out.svg! });
        else
            content.push({
                type: 'image',
                data: out.png!.toString('base64'),
                mimeType: 'image/png',
            });
        return { content };
    } catch (e) {
        if (e instanceof PedigreeError) return errorResult(e.message);
        return errorResult(
            `Pedigree generation failed unexpectedly: ${(e as Error).message}`,
        );
    }
}
