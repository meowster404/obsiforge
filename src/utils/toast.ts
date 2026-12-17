export interface ToastItem {
  id: string;
  type: 'error' | 'success' | 'info';
  message: string;
}

type Listener = (toasts: ToastItem[]) => void;

let items: ToastItem[] = [];
const listeners = new Set<Listener>();

function emit() {
  const snapshot = [...items];
  listeners.forEach(fn => fn(snapshot));
}

export function pushToast(type: ToastItem['type'], message: string, durationMs = 5000) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  items = [...items.slice(-4), { id, type, message }];
  emit();
  if (durationMs > 0) {
    setTimeout(() => dismissToast(id), durationMs);
  }
}

export function dismissToast(id: string) {
  items = items.filter(t => t.id !== id);
  emit();
}

export function subscribeToasts(fn: Listener): () => void {
  listeners.add(fn);
  fn([...items]);
  return () => {
    listeners.delete(fn);
  };
}

export const notifyError = (msg: string) => pushToast('error', msg, 6500);
export const notifySuccess = (msg: string) => pushToast('success', msg, 4000);
export const notifyInfo = (msg: string) => pushToast('info', msg, 4000);
