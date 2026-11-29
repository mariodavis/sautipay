import { describe, it, expect } from 'vitest';
import { speak } from './voice';
describe('voice adapter', () => {
  it('exposes a speak function', () => expect(typeof speak).toBe('function'));
});
