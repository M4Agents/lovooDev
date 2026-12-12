import { describe, it, expect } from 'vitest';
import { buildGraphCreatePayload, templateSampleFileError } from '../templateCreate.js';

const BASE = {
  name: 'pedido_enviado',
  language: 'pt_BR',
  category: 'UTILITY',
  body_text: 'Olá {{1}}, seu pedido {{2}} saiu para entrega.',
  examples: { body: { '1': 'João', '2': 'ORD-1' } },
};

describe('buildGraphCreatePayload', () => {
  it('TC-01: BODY posicional com exemplos', () => {
    const result = buildGraphCreatePayload(BASE);
    expect(result.ok).toBe(true);
    expect(result.payload.parameter_format).toBe('POSITIONAL');
    expect(result.payload.allow_category_change).toBe(true);
    expect(result.payload.components[0]).toEqual({
      type: 'BODY',
      text: BASE.body_text,
      example: { body_text: [['João', 'ORD-1']] },
    });
  });

  it('TC-02: HEADER TEXT + BODY nomeado + FOOTER', () => {
    const result = buildGraphCreatePayload({
      name: 'boas_vindas',
      language: 'pt_BR',
      category: 'MARKETING',
      header_text: 'Olá {{first_name}}',
      body_text: 'Seu pedido {{order_id}} está pronto.',
      footer_text: 'Lovoo CRM',
      examples: {
        header: { first_name: 'Ana' },
        body: { order_id: 'ORD-9' },
      },
    });
    expect(result.ok).toBe(true);
    expect(result.payload.parameter_format).toBe('NAMED');
    expect(result.payload.components).toHaveLength(3);
    expect(result.payload.components[0].example.header_text_named_params).toEqual([
      { param_name: 'first_name', example: 'Ana' },
    ]);
    expect(result.payload.components[2]).toEqual({ type: 'FOOTER', text: 'Lovoo CRM' });
  });

  it('TC-03: AUTHENTICATION rejeitado', () => {
    expect(buildGraphCreatePayload({ ...BASE, category: 'AUTHENTICATION' }).error)
      .toBe('authentication_not_supported');
  });

  it('TC-04: components crus continuam rejeitados', () => {
    expect(buildGraphCreatePayload({ ...BASE, components: [{ type: 'BODY', text: 'x' }] }).error)
      .toBe('buttons_not_supported');
  });

  it('TC-13: um componente BUTTONS na ordem do usuário', () => {
    const result = buildGraphCreatePayload({
      ...BASE,
      category: 'MARKETING',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Sim' },
        { type: 'URL', text: 'Site', url: 'https://example.com/loja' },
        { type: 'URL', text: 'Pedido', url: 'https://example.com/p/{{1}}', example: 'abc' },
        { type: 'PHONE_NUMBER', text: 'Ligar', phone_number: '+5511999999999' },
        { type: 'COPY_CODE', example: 'PROMO10' },
      ],
    });
    expect(result.ok).toBe(true);
    const buttons = result.payload.components.find((item) => item.type === 'BUTTONS');
    expect(buttons.buttons.map((item) => item.type)).toEqual([
      'QUICK_REPLY', 'URL', 'URL', 'PHONE_NUMBER', 'COPY_CODE',
    ]);
    expect(buttons.buttons[2].example).toEqual(['https://example.com/p/abc']);
    expect(buttons.buttons[4]).toEqual({ type: 'COPY_CODE', example: 'PROMO10' });
  });

  it('TC-14: limites e combinações inválidas de botões', () => {
    expect(buildGraphCreatePayload({
      ...BASE,
      buttons: Array.from({ length: 11 }, () => ({ type: 'QUICK_REPLY', text: 'Ok' })),
    }).error).toBe('invalid_template_buttons');
    expect(buildGraphCreatePayload({
      ...BASE,
      buttons: [
        { type: 'QUICK_REPLY', text: 'A' },
        { type: 'URL', text: 'Site', url: 'https://example.com' },
        { type: 'QUICK_REPLY', text: 'B' },
      ],
    }).error).toBe('invalid_template_buttons');
    expect(buildGraphCreatePayload({
      ...BASE,
      category: 'UTILITY',
      buttons: [{ type: 'COPY_CODE', example: 'PROMO10' }],
    }).error).toBe('copy_code_marketing_only');
    expect(buildGraphCreatePayload({
      ...BASE,
      buttons: [{ type: 'URL', text: 'Site', url: 'https://example.com/{{1}}/x', example: 'a' }],
    }).error).toBe('invalid_template_buttons');
  });

  it('TC-05: mídia sem handle de servidor é recusada; formato desconhecido também', () => {
    expect(buildGraphCreatePayload({ ...BASE, header_format: 'IMAGE' }).error)
      .toBe('media_sample_required');
    expect(buildGraphCreatePayload({ ...BASE, header_format: 'GIF' }).error)
      .toBe('media_not_supported');
    expect(buildGraphCreatePayload({ ...BASE, header_handle: '4::from-client' }).error)
      .toBe('invalid_request');
  });

  it('TC-10: cabeçalho de imagem, vídeo e documento usa só o handle do servidor', () => {
    for (const format of ['IMAGE', 'VIDEO', 'DOCUMENT']) {
      const result = buildGraphCreatePayload({
        ...BASE,
        header_format: format,
        header_text: '',
        header_sample_handle: '4::exemplo',
      });
      expect(result.ok).toBe(true);
      expect(result.payload.components[0]).toEqual({
        type: 'HEADER',
        format,
        example: { header_handle: ['4::exemplo'] },
      });
      expect(result.payload.components[1].type).toBe('BODY');
    }
  });

  it('TC-11: texto e ausência de cabeçalho permanecem; mídia não combina com texto', () => {
    const none = buildGraphCreatePayload({ ...BASE, header_format: 'NONE', header_text: '' });
    expect(none.ok).toBe(true);
    expect(none.payload.components.map((item) => item.type)).toEqual(['BODY']);
    expect(buildGraphCreatePayload({ ...BASE, header_format: 'NONE', header_text: 'Olá' }).error)
      .toBe('invalid_template_header');
    expect(buildGraphCreatePayload({
      ...BASE,
      header_format: 'IMAGE',
      header_text: 'Olá',
      header_sample_handle: '4::exemplo',
    }).error).toBe('invalid_template_header');
    expect(JSON.stringify(none.payload)).not.toContain('header_handle');
  });

  it('TC-13: handle da Graph é preservado; limite e vazio continuam recusados', () => {
    const samples = [
      `4::${'a'.repeat(620)}`,
      '4::ab cd',
      '4::https://cdn.meta.test/arquivo',
      `4::${'b'.repeat(16381)}`,
    ];
    expect(samples[0]).toHaveLength(623);
    expect(samples[3]).toHaveLength(16384);
    for (const handle of samples) {
      for (const format of ['IMAGE', 'VIDEO', 'DOCUMENT']) {
        const result = buildGraphCreatePayload({
          ...BASE,
          header_format: format,
          header_text: '',
          header_sample_handle: handle,
        });
        expect(result.ok).toBe(true);
        expect(result.payload.components[0].example.header_handle).toEqual([handle]);
      }
    }
    expect(buildGraphCreatePayload({
      ...BASE,
      header_format: 'IMAGE',
      header_text: '',
      header_sample_handle: `4::${'c'.repeat(16382)}`,
    }).error).toBe('media_sample_required');
    expect(buildGraphCreatePayload({
      ...BASE,
      header_format: 'VIDEO',
      header_text: '',
      header_sample_handle: '   ',
    }).error).toBe('media_sample_required');
    const text = buildGraphCreatePayload(BASE);
    expect(text.ok).toBe(true);
    expect(JSON.stringify(text.payload)).not.toContain('header_handle');
  });

  it('TC-12: exemplo acima do limite ou MIME incompatível', () => {
    expect(templateSampleFileError('IMAGE', 'image/webp', 100)).toBe('media_asset_type_unsupported');
    expect(templateSampleFileError('VIDEO', 'video/3gpp', 100)).toBe('media_asset_type_unsupported');
    expect(templateSampleFileError('IMAGE', 'image/jpeg', (5 * 1024 * 1024) + 1)).toBe('media_asset_too_large');
    expect(templateSampleFileError('DOCUMENT', 'application/pdf', 1024)).toBeNull();
  });

  it('TC-06: variáveis inválidas e exemplos obrigatórios', () => {
    expect(buildGraphCreatePayload({ ...BASE, body_text: 'Oi {{2}}' }).error)
      .toBe('invalid_template_variables');
    expect(buildGraphCreatePayload({ ...BASE, body_text: 'Oi {{1}} e {{nome}}' }).error)
      .toBe('invalid_template_variables');
    expect(buildGraphCreatePayload({ ...BASE, examples: { body: { '1': 'João' } } }).error)
      .toBe('invalid_template_examples');
    expect(buildGraphCreatePayload({
      ...BASE,
      body_text: 'Olá {{lead.name}}',
      examples: { body: { 'lead.name': 'João' } },
    }).error).toBe('invalid_template_variables');
  });

  it('TC-07: footer com variável e body vazio', () => {
    expect(buildGraphCreatePayload({ ...BASE, footer_text: 'tchau {{1}}' }).error)
      .toBe('invalid_template_footer');
    expect(buildGraphCreatePayload({ ...BASE, body_text: '   ' }).error)
      .toBe('invalid_template_body');
  });

  it('TC-08: nome inválido e idioma fora da allowlist', () => {
    expect(buildGraphCreatePayload({ ...BASE, name: 'Hello World' }).error)
      .toBe('invalid_template_name');
    expect(buildGraphCreatePayload({ ...BASE, language: 'xx_ZZ' }).error)
      .toBe('invalid_template_language');
  });

  it('TC-09: body sem variáveis omite example', () => {
    const result = buildGraphCreatePayload({
      name: 'aviso_simples',
      language: 'pt_BR',
      category: 'UTILITY',
      body_text: 'Loja fechada amanhã.',
    });
    expect(result.ok).toBe(true);
    expect(result.payload.components[0].example).toBeUndefined();
  });
});
