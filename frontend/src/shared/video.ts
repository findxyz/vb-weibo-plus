export const VIDEO_FRAME_HEIGHT = 200;
export const VIDEO_MIN_WIDTH = 100;
export const VIDEO_PLAYER_WIDTH = 356;
export const VIDEO_MAX_WIDTH = VIDEO_PLAYER_WIDTH;

export type VideoFrameFit = {
  width: number;
  contained: boolean;
};

export function fitVideoFrame(width: number, height: number): VideoFrameFit | undefined {
  if (!width || !height) return undefined;
  const natural = Math.round((VIDEO_FRAME_HEIGHT * width) / height);
  return {
    width: Math.min(VIDEO_MAX_WIDTH, Math.max(VIDEO_MIN_WIDTH, natural)),
    contained: natural > VIDEO_MAX_WIDTH,
  };
}
