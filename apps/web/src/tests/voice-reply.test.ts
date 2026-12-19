import { afterEach, expect, it, vi } from 'vitest';
import { handleVoiceReply } from '../voice-reply';
import { speak } from '../wake';

vi.mock('../wake', () => ({ speak: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

it('plays an approved robot reply only in the focused app', async () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  handleVoiceReply({ robot: 'robot-1', cue: 'wake' });
  await vi.waitFor(() => expect(speak).toHaveBeenCalledWith('네, 말씀하세요', expect.any(Function)));
  handleVoiceReply({ robot: 'robot-1', cue: 'constructor' });
  focus.mockReturnValue(false);
  handleVoiceReply({ robot: 'robot-1', cue: 'done' });
  await new Promise((done) => setTimeout(done, 0));
  expect(speak).toHaveBeenCalledTimes(1);
});


it('plays the original FOOTHOLD recording for many_people instead of synthesizing a refusal', async () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  let source = '';
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    source = this.src;
    return Promise.resolve();
  });
  handleVoiceReply({ robot: 'robot-1', cue: 'many_people' });
  await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
  expect(source).toMatch(/many_people[^/]*\.wav/);
  expect(speak).not.toHaveBeenCalled();
});
