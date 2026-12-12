import type { Attitude } from './api';

export const OFFICIAL_ATTITUDES = [
  '太开心',
  '鼓掌',
  '嘻嘻',
  '哈哈',
  '抱一抱',
  '憧憬',
  '哇',
  '666',
  '求饶',
  '打call',
  '彩虹屁',
  '送花花',
  '爱慕',
  '期待',
  '点赞',
  '不愧是你',
  'yeah',
  '比耶',
  '努力',
  '来抱抱',
  '给你小心心',
  '心',
  'good',
  '干杯',
  '赞啊',
] as const;

export const ATTITUDE_ICONS: Record<string, string> = {
  good: '👍',
  点赞: '👍',
  赞啊: '👍',
  干杯: '🍺',
  心: '❤️',
  给你小心心: '💗',
  送花花: '💐',
  爱慕: '😘',
  憧憬: '😍',
  太开心: '😆',
  哈哈: '😃',
  嘻嘻: '😁',
  哇: '🤩',
  '666': '🤙',
  期待: '🤞',
  抱一抱: '🤗',
  来抱抱: '🫂',
  鼓掌: '👏',
  求饶: '🙏',
  打call: '🙌',
  彩虹屁: '🌈',
  不愧是你: '💯',
  yeah: '🥳',
  比耶: '✌️',
  努力: '💪',
};

export function applyOptimisticAttitude(
  current: Attitude[],
  name: string,
  nextSelected: boolean,
): Attitude[] {
  const next = current.map((item) => ({ ...item }));
  const index = next.findIndex((item) => item.name === name);
  if (index >= 0) {
    const existing = next[index];
    const wasSelected = Boolean(existing.selected);
    if (wasSelected === nextSelected) return next;
    const count = (existing.count ?? 0) + (nextSelected ? 1 : -1);
    if (count <= 0) {
      next.splice(index, 1);
    } else {
      next[index] = { ...existing, count, selected: nextSelected };
    }
    return next;
  }
  if (!nextSelected) return next;
  next.push({ name, count: 1, selected: true });
  return next;
}
