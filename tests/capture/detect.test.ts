import { expect, test } from 'vitest';
import { detectSource } from '../../src/capture/detect.ts';
import { classifyYtDlpError } from '../../src/capture/video.ts';

test.each([
  ['https://youtu.be/abc', 'youtube', 'video', 'videography'],
  ['https://www.youtube.com/watch?v=abc', 'youtube', 'video', 'videography'],
  ['https://vimeo.com/123', 'vimeo', 'video', 'videography'],
  ['https://www.tiktok.com/@a/video/1', 'tiktok', 'video', 'videography'],
  ['https://x.com/figma/status/1', 'x', 'social', 'videography'],
  ['https://twitter.com/figma/status/1', 'x', 'social', 'videography'],
  ['https://www.instagram.com/p/xyz/', 'instagram', 'social', 'photography'],
  ['https://www.pinterest.com/pin/1/', 'pinterest', 'social', 'graphic'],
  ['https://uk.pinterest.co.uk/pin/1/', 'pinterest', 'social', 'graphic'],
  ['https://pin.it/abc', 'pinterest', 'social', 'graphic'],
  ['https://dribbble.com/shots/1', 'dribbble', 'social', 'web'],
  ['https://www.behance.net/gallery/1', 'behance', 'social', 'graphic'],
  ['https://whatships.com/videos/figma-3d-transforms/', 'whatships', 'whatships', 'motion'],
  ['https://whatships.com/', 'website', 'website', 'web'],
  ['https://stillpage.ai', 'website', 'website', 'web'],
  ['https://notyoutube.com/watch', 'website', 'website', 'web'],
  ['not a url', 'website', 'website', 'web'],
])('detectSource(%s)', (url, platform, strategy, cat) => {
  expect(detectSource(url)).toEqual({ platform, strategy, defaultCategory: cat });
});

test('classifyYtDlpError recognises login walls', () => {
  expect(
    classifyYtDlpError('ERROR: [Instagram] xyz: Requested content is not available, rate-limit reached or login required. Use --cookies'),
  ).toBe('signin');
  expect(classifyYtDlpError("ERROR: [youtube] abc: Sign in to confirm you're not a bot")).toBe('signin');
  expect(classifyYtDlpError('ERROR: [Instagram] xyz: No video formats found!')).toBe('no_video');
  expect(classifyYtDlpError("ERROR: [twitter] 1: There's no video in this tweet")).toBe('no_video');
  expect(classifyYtDlpError('ERROR: [youtube] abc: Video unavailable')).toBe('unavailable');
  expect(classifyYtDlpError('ERROR: Unable to download: HTTP Error 404: Not Found')).toBe('unavailable');
  expect(classifyYtDlpError('ERROR: This post is unavailable')).toBe('unavailable');
  expect(classifyYtDlpError('something else broke')).toBe('other');
});
