import { describe, it, expect } from 'vitest';
import { analyzeTemplate, buildGraphComponents, validateParameterValues } from '../templateEngine.js';

function template(buttons, header) {
  return {
    name: 'oferta',
    language: 'pt_BR',
    category: 'MARKETING',
    parameter_format: 'POSITIONAL',
    components: [
      ...(header ? [{ type: 'HEADER', format: header }] : []),
      { type: 'BODY', text: 'Olá' },
      { type: 'BUTTONS', buttons },
    ],
  };
}

const identity = { templateIdentity: { name: 'oferta', language: 'pt_BR' } };

describe('envio de botões estendidos', () => {
  it('duas URLs dinâmicas usam o índice original de cada botão', () => {
    const raw = template([
      { type: 'URL', text: 'A', url: 'https://example.com/a/{{1}}' },
      { type: 'URL', text: 'B', url: 'https://example.com/b/{{1}}' },
    ]);
    const analysis = analyzeTemplate(raw);
    expect(analysis.supported).toBe(true);
    const values = { body: {}, url: { '0': 'um', '1': 'dois' } };
    expect(validateParameterValues(analysis.parameters, values, {
      buttons: analysis.buttons,
      parameterFormat: analysis.parameter_format,
      headerMediaFormat: analysis.headerMediaFormat,
    }).valid).toBe(true);
    const components = buildGraphComponents(raw.components, 'POSITIONAL', values, identity);
    expect(components).toEqual([
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'um' }] },
      { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'dois' }] },
    ]);
  });

  it('URL estática com dinâmica só envia o parâmetro da dinâmica', () => {
    const raw = template([
      { type: 'URL', text: 'Fixa', url: 'https://example.com/loja' },
      { type: 'URL', text: 'Livre', url: 'https://example.com/p/{{1}}' },
    ]);
    const analysis = analyzeTemplate(raw);
    expect(analysis.supported).toBe(true);
    const missing = validateParameterValues(analysis.parameters, { body: {} }, {
      buttons: analysis.buttons,
      parameterFormat: analysis.parameter_format,
    });
    expect(missing.valid).toBe(false);
    const components = buildGraphComponents(raw.components, 'POSITIONAL', { body: {}, url: { '1': 'abc' } }, identity);
    expect(components).toEqual([
      { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'abc' }] },
    ]);
  });

  it('código promocional e imagem enviam o cupom no índice do botão', () => {
    const raw = template([
      { type: 'QUICK_REPLY', text: 'Quero' },
      { type: 'COPY_CODE' },
    ], 'IMAGE');
    const analysis = analyzeTemplate(raw);
    expect(analysis.supported).toBe(true);
    expect(analysis.headerMediaFormat).toBe('IMAGE');
    const values = { body: {}, coupon: { '1': 'PROMO10' } };
    expect(validateParameterValues(analysis.parameters, values, {
      buttons: analysis.buttons,
      parameterFormat: analysis.parameter_format,
      headerMediaFormat: 'IMAGE',
    }).valid).toBe(true);
    const components = buildGraphComponents(raw.components, 'POSITIONAL', values, {
      ...identity,
      headerMedia: { mediaId: 'mid', mediaType: 'IMAGE', filename: 'a.jpg' },
    });
    expect(components[0]).toEqual({ type: 'header', parameters: [{ type: 'image', image: { id: 'mid' } }] });
    expect(components[1].sub_type).toBe('quick_reply');
    expect(components[1].index).toBe('0');
    expect(components[2]).toEqual({
      type: 'button',
      sub_type: 'copy_code',
      index: '1',
      parameters: [{ type: 'coupon_code', coupon_code: 'PROMO10' }],
    });
    expect(JSON.stringify(components)).not.toContain('PROMO10'.repeat(2));
  });

  it('código ausente e resposta rápida intercalada não ficam prontos', () => {
    const copy = analyzeTemplate(template([{ type: 'COPY_CODE' }]));
    expect(validateParameterValues(copy.parameters, { body: {} }, {
      buttons: copy.buttons,
      parameterFormat: copy.parameter_format,
    }).valid).toBe(false);
    const mixed = analyzeTemplate(template([
      { type: 'QUICK_REPLY', text: 'A' },
      { type: 'URL', text: 'Site', url: 'https://example.com' },
      { type: 'QUICK_REPLY', text: 'B' },
    ]));
    expect(mixed.supported).toBe(false);
  });
});
