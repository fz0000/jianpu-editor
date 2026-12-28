/**
 * MusicXML 音高（step / alter / octave）与简谱（音级 / 升降号 / 八度点）互换。
 *
 * 八度点的基准与播放、MIDI 导出、移调一致：`tonicMidiBase(tonic, 4)`（C4–B4 窗口），
 * 见 `midi/import.ts` 的 `importTonicBase`。
 *
 * 与 MIDI 导入的区别：MusicXML 写明了音名，所以「升 6 还是降 7」按乐谱的写法定
 * （音名相对调主字母数几度就是几级），不靠 `pitchToMapping` 的 preferFlat 猜。
 */
import {
  DEGREE_PC,
  LETTER_PC,
  mappingToMidi,
  pitchToMapping,
  tonicMidiBase,
  type PitchMapping,
} from '../core/constants';
import type { Accidental, Degree, Tonic } from '../core/model';

export const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
export type Step = (typeof STEPS)[number];

export interface XmlPitch {
  step: Step;
  /** 半音偏移：-2..2（重降 / 降 / 还原 / 升 / 重升） */
  alter: number;
  octave: number;
}

export function isStep(s: string): s is Step {
  return (STEPS as readonly string[]).includes(s);
}

/** step/alter/octave → MIDI 音高（C4 = 60）。微分音的 alter 四舍五入到半音 */
export function xmlPitchToMidi(p: XmlPitch): number {
  return 12 * (p.octave + 1) + LETTER_PC[p.step] + Math.round(p.alter);
}

/** 音名字母沿 C D E F G A B 平移 n 个音级（移调乐器的 `<diatonic>` 用） */
export function shiftStep(step: Step, diatonic: number): Step {
  const idx = STEPS.indexOf(step);
  return STEPS[(((idx + diatonic) % 7) + 7) % 7];
}

function accidentalFromOffset(offset: number): Accidental {
  return offset > 0 ? 'sharp' : offset < 0 ? 'flat' : 'natural';
}

/**
 * MIDI 音高 + 乐谱写的音名字母 → 简谱 (音级, 升降号, 八度)。
 *
 * 音级 = 音名字母相对调主字母的度数；升降号 = 实际音高与该音级「自然音」之差。
 * 差超过一个半音（重升 / 重降，或调主是表外的异名调）时退回 `pitchToMapping`，
 * 因为简谱模型只写得出单个升降号。`letter` 为 null（不知道写法）时同样退回。
 * 八度点不在这里钳制，调用方负责（要统计钳制个数）。
 */
export function spellMidi(midi: number, letter: Step | null, tonic: Tonic, preferFlat: boolean): PitchMapping {
  const base = tonicMidiBase(tonic, 4);
  if (letter) {
    const degree = ((((STEPS.indexOf(letter) - STEPS.indexOf(tonic.letter)) % 7) + 7) % 7) + 1;
    const diff = midi - base - DEGREE_PC[degree as Degree];
    const octave = Math.round(diff / 12) + 0; // + 0 把 -0 变成 0
    const offset = diff - octave * 12;
    if (Math.abs(offset) <= 1) {
      return { degree: degree as Degree, accidental: accidentalFromOffset(offset), octave };
    }
  }
  return pitchToMapping(midi, base, preferFlat);
}

/**
 * 简谱 (音级, 升降号, 八度) → MusicXML 音高。音名从调主字母数起：1=bE 时升 4 写作 A 还原，
 * 不是从 MIDI 号反推（反推会把降号调里的音写成升号）。
 */
export function mappingToXmlPitch(m: PitchMapping, tonic: Tonic): XmlPitch {
  const step = shiftStep(tonic.letter, m.degree - 1);
  const midi = mappingToMidi(m, tonicMidiBase(tonic, 4));
  const octave = Math.round((midi - LETTER_PC[step] - 12) / 12);
  return { step, alter: midi - (12 * (octave + 1) + LETTER_PC[step]), octave };
}
