import type { Individual } from '../types.js';
import {
    buildOpxModel,
    modelToInvitae,
    DatasetConversionError,
} from '../opx/dataset-to-invitae.js';
import { PedigreeError } from '../opx/errors.js';
import type { OpxRenderer } from '../opx/renderer.js';

export interface GeneratePedigreeInput {
    dataset?: Individual[];
    xml?: string;
    format?: 'png' | 'svg';
    dpi?: 150 | 300 | 600;
    max_dimension?: number;
    legend?: boolean;
    width?: number;
    height?: number;
    symbol_size?: number;
    background?: string;
    labels?: string[];
}

export type ToolContent =
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mimeType: 'image/png' };

export interface ToolResult {
    [key: string]: unknown;
    content: ToolContent[];
    isError?: true;
}

const DEPRECATED = [
    'width',
    'height',
    'symbol_size',
    'background',
    'labels',
] as const;

const OPX_ECHO_HEADER =
    'OPX XML of this pedigree. Open or edit it in the open-pedigree-xml web app (import it as Invitae XML), or pass it back as the "xml" parameter to re-render after changes:';

export function errorResult(message: string): ToolResult {
    return { isError: true, content: [{ type: 'text', text: message }] };
}

export async function generatePedigree(
    input: GeneratePedigreeInput,
    renderer: OpxRenderer,
): Promise<ToolResult> {
    const hasDataset = input.dataset !== undefined;
    const hasXml = input.xml !== undefined && input.xml.trim() !== '';
    if (hasDataset === hasXml)
        return errorResult(
            hasDataset
                ? 'Provide exactly one of "dataset" (JSON) or "xml" (OPX), not both.'
                : 'Provide exactly one of "dataset" (JSON array of individuals) or "xml" (OPX/Invitae XML document). Call get_pedigree_documentation for both formats.',
        );

    const warnings: string[] = [];
    const ignored = DEPRECATED.filter(k => input[k] !== undefined);
    if (ignored.length)
        warnings.push(
            `Ignored deprecated parameters: ${ignored.join(', ')} (the OPX engine sizes the drawing; use max_dimension/dpi).`,
        );

    let xml: string;
    try {
        if (hasDataset) {
            const model = buildOpxModel(input.dataset!);
            warnings.push(...model.warnings);
            xml = modelToInvitae(model);
        } else {
            xml = input.xml!;
        }
        const format = input.format ?? 'png';
        const out = await renderer.render({
            xml,
            format,
            dpi: input.dpi ?? 150,
            legend: input.legend ?? true,
            maxDimension: input.max_dimension ?? 2048,
        });

        const summary =
            `Pedigree generated successfully (${format.toUpperCase()} format)!\n` +
            `Individuals: ${out.individualCount}\nGenerations: ${out.generationCount}\nDimensions: ${Math.round(out.width)}x${Math.round(out.height)}px` +
            (warnings.length ? `\nWarnings:\n- ${warnings.join('\n- ')}` : '');

        const content: ToolContent[] = [{ type: 'text', text: summary }];
        if (out.format === 'svg')
            content.push({ type: 'text', text: out.svg! });
        else
            content.push({
                type: 'image',
                data: out.png!.toString('base64'),
                mimeType: 'image/png',
            });
        if (hasDataset)
            content.push({ type: 'text', text: `${OPX_ECHO_HEADER}\n${xml}` });
        return { content };
    } catch (e) {
        if (e instanceof DatasetConversionError || e instanceof PedigreeError)
            return errorResult(e.message);
        return errorResult(
            `Pedigree generation failed unexpectedly: ${(e as Error).message}`,
        );
    }
}
