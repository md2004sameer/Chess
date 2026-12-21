// Keep playing in this document when a browser denies storage or hits its quota.
const memory = new Map();
export const tab = {
  getItem(key) {
    if (memory.has(key)) return memory.get(key);
    try { return sessionStorage.getItem(key); } catch { return null; }
  },
  setItem(key, value) {
    try {
      sessionStorage.setItem(key, value);
      memory.delete(key);
      return true;
    } catch {
      memory.set(key, String(value));
      return false;
    }
  },
  removeItem(key) {
    memory.delete(key);
    try { sessionStorage.removeItem(key); } catch { memory.set(key, null); }
  },
  json(key) {
    try { return JSON.parse(this.getItem(key)); } catch { return null; }
  }
};

export function clearPlayerData() {
  const keys = new Set(memory.keys());
  try {
    for (let i = 0; i < sessionStorage.length; i++) keys.add(sessionStorage.key(i));
  } catch { /* Only memory is available. */ }
  for (const key of keys) {
    if (/^square-one\.(account$|local-names$|game-id|computer|last-room|room-token\.|create\.)/.test(key)) {
      tab.removeItem(key);
    }
  }
  try { localStorage.removeItem("square-one.local-names"); } catch { /* Optional preferences. */ }
}
