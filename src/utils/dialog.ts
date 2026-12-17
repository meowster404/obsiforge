export interface DialogRequest {
  id: string;
  kind: 'confirm' | 'prompt';
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  placeholder?: string;
  defaultValue?: string;
  resolve: (value: any) => void;
}

type DialogListener = (req: DialogRequest | null) => void;

let currentDialog: DialogRequest | null = null;
const listeners = new Set<DialogListener>();

function emit() {
  listeners.forEach(fn => fn(currentDialog));
}

export function subscribeDialog(fn: DialogListener): () => void {
  listeners.add(fn);
  fn(currentDialog);
  return () => {
    listeners.delete(fn);
  };
}

export function resolveActiveDialog(value: any) {
  if (currentDialog) {
    const res = currentDialog.resolve;
    currentDialog = null;
    emit();
    res(value);
  }
}

export function customConfirm(
  message: string,
  options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
): Promise<boolean> {
  return new Promise((resolve) => {
    currentDialog = {
      id: `${Date.now()}`,
      kind: 'confirm',
      title: options?.title || 'Confirm Action',
      message,
      confirmLabel: options?.confirmLabel || 'Confirm',
      cancelLabel: options?.cancelLabel || 'Cancel',
      danger: options?.danger ?? false,
      resolve
    };
    emit();
  });
}

export function customPrompt(
  message: string,
  options?: { title?: string; placeholder?: string; defaultValue?: string; confirmLabel?: string }
): Promise<string | null> {
  return new Promise((resolve) => {
    currentDialog = {
      id: `${Date.now()}`,
      kind: 'prompt',
      title: options?.title || 'Input Required',
      message,
      placeholder: options?.placeholder || '',
      defaultValue: options?.defaultValue || '',
      confirmLabel: options?.confirmLabel || 'Submit',
      cancelLabel: 'Cancel',
      resolve
    };
    emit();
  });
}
