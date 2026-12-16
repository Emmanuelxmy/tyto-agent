import { framesPerSecond, Load } from '../pace';

describe('how often the dust is drawn', () => {
  it('is smooth while someone is talking or the dust is settling', () => {
    expect(framesPerSecond({ phase: 'listening', moving: false, calm: false, idleFor: 0 })).toBe(60);
    expect(framesPerSecond({ phase: 'idle', moving: true, calm: false, idleFor: 1 })).toBe(60);
  });

  it('drops at rest, then stops when Tyto is left alone', () => {
    expect(framesPerSecond({ phase: 'idle', moving: false, calm: false, idleFor: 5 })).toBe(20);
    expect(framesPerSecond({ phase: 'idle', moving: false, calm: false, idleFor: 31 })).toBe(0);
  });

  it('never stops during a conversation', () => {
    expect(framesPerSecond({ phase: 'thinking', moving: false, calm: false, idleFor: 0 })).toBeGreaterThan(0);
  });

  it('stays low with Reduce Motion on', () => {
    expect(framesPerSecond({ phase: 'speaking', moving: true, calm: true, idleFor: 0 })).toBe(10);
  });
});

describe('keeping up', () => {
  it('leaves a fast phone alone', () => {
    const load = new Load(45000);
    for (let i = 0; i < 200; i++) load.drew(2);
    expect(load).toMatchObject({ grains: 45000, struggling: false });
  });

  it('ignores a single hiccup', () => {
    const load = new Load(45000);
    load.drew(80);
    for (let i = 0; i < 20; i++) load.drew(2);
    expect(load.grains).toBe(45000);
  });

  it('thins the dust on a slow phone, then halves the frames, and no further', () => {
    const load = new Load(45000);
    for (let i = 0; i < 400; i++) load.drew(30);
    expect(load.grains).toBeGreaterThanOrEqual(12000);
    expect(load.grains).toBeLessThan(20000);
    expect(load.struggling).toBe(true);
    expect(framesPerSecond({ phase: 'speaking', moving: true, calm: false, idleFor: 0, struggling: true })).toBe(30);
  });
});
