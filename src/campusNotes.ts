export const campusNotes = [
  ['少一点等待', '多一点校园的精彩'],
  ['今天也要', '和热爱保持连接'],
  ['网络交给微连', '青春留给自己'],
  ['连接校园', '也连接远方'],
  ['宜宾的风', '吹来新的期待'],
  ['世界很大', '从这里出发'],
  ['偶尔慢一点', '也没关系'],
  ['今天的努力', '明天会有回音'],
  ['山水有相逢', '青春正当时'],
  ['认识世界', '从一次连接开始'],
  ['网速可以很快', '生活可以慢慢来'],
  ['小恐龙在线', '陪你探索校园'],
  ['忙着追梦', '别忘了看看晚霞'],
  ['一路有微连', '校园更方便'],
] as const;

const key = 'we1link.campusNote';
type NoteStorage = Pick<Window, 'sessionStorage' | 'localStorage'>;

// A reload belongs to the same window. Only the last index crosses windows.
export function noteForWindow(storage: NoteStorage, random = Math.random) {
  let previous = -1;
  try {
    const current = storage.sessionStorage.getItem(key);
    if (current !== null && campusNotes[Number(current)]) return campusNotes[Number(current)];
    const last = storage.localStorage.getItem(key);
    if (last !== null && campusNotes[Number(last)]) previous = Number(last);
  } catch {
    // Storage can be disabled. A window can still show a local message.
  }

  // Draw once, skipping the previous index without a retry loop.
  const choices = previous < 0 ? campusNotes.length : campusNotes.length - 1;
  const draw = Math.floor(random() * choices);
  const index = previous >= 0 && draw >= previous ? draw + 1 : draw;
  try {
    storage.sessionStorage.setItem(key, String(index));
    storage.localStorage.setItem(key, String(index));
  } catch {
    // The caller retains the selection even if the profile is read-only.
  }
  return campusNotes[index];
}
