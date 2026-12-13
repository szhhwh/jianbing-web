export const BOARD_FONT = '"Kaiti SC","STKaiti","KaiTi","BiauKai","TW-Kai","Noto Serif SC","Source Han Serif SC","Noto Serif CJK SC","Songti SC",serif';

export function hashHue(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index++) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash % 360;
}

export function playerColor(userId: string) {
  return `hsl(${hashHue(userId)}, 45%, 38%)`;
}
