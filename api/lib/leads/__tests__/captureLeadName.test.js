import { describe, expect, it } from 'vitest';
import { isPlaceholderName } from '../../webhook/contactNameResolver.js';
import { captureLeadName, isCapturableLeadName } from '../captureLeadName.js';

describe('captureLeadName', () => {
  it('preserva nome real e colapsa espaços', () => {
    expect(captureLeadName('  Maria   José  ')).toBe('Maria José');
    expect(captureLeadName('Ângela Costa')).toBe('Ângela Costa');
  });

  it('troca ausência e placeholders pelo rótulo substituível', () => {
    for (const value of [null, undefined, '', '   ', '.', 'Lead WhatsApp', 'Contato 5511999999999', '12345', 'Lead sem nome']) {
      expect(captureLeadName(value)).toBe('Lead WhatsApp');
      expect(isCapturableLeadName(value)).toBe(false);
    }
  });

  it('não altera o classificador global', () => {
    expect(isPlaceholderName('Lead sem nome')).toBe(false);
    expect(isPlaceholderName('.')).toBe(true);
    expect(isPlaceholderName('Maria José')).toBe(false);
  });
});
