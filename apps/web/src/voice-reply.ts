import manyPeopleReply from './voice-replies/many_people.wav?url';

const REPLIES = {
  wake: '네, 말씀하세요',
  done: '알겠습니다',
  stopped: '정지합니다',
  unknown: '잘 못 들었어요',
  refused: '지금은 못 해요',
  error: '지금은 못 해요',
} as const;

export function handleVoiceReply(frame: { robot?: unknown; cue?: unknown }) {
  if (!document.hasFocus() || document.hidden || typeof frame.robot !== 'string' ||
      typeof frame.cue !== 'string') return;
  if (frame.cue === 'many_people') {
    void new Audio(manyPeopleReply).play().catch(() => {});
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(REPLIES, frame.cue)) return;
  const phrase = REPLIES[frame.cue as keyof typeof REPLIES];
  void import('./wake').then(({ speak }) => {
    if (document.hasFocus() && !document.hidden) speak(phrase, () => {});
  }).catch(() => {}); // A failed sound cannot affect the realtime connection.
}
