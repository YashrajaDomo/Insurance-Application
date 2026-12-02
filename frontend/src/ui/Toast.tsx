// Short-lived messages after an action ("Policy approved."). Wrap the app in <ToastProvider>,
// then call useToast()(message) or useToast()(message, 'error'). Messages are announced via aria-live.
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

type Tone = 'success' | 'error';
type ShowToast = (message: string, tone?: Tone) => void;

interface Toast {
  id: number;
  message: string;
  tone: Tone;
}

// Outside a provider (e.g. in a component test) toasts are silently ignored.
const ToastContext = createContext<ShowToast>(() => {});

export const useToast = () => useContext(ToastContext);

let nextId = 1;

export function ToastProvider({ children, duration = 5000 }: { children: ReactNode; duration?: number }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = (id: number) => setToasts((list) => list.filter((t) => t.id !== id));
  const show = useCallback<ShowToast>(
    (message, tone = 'success') => {
      const id = nextId++;
      setToasts((list) => [...list, { id, message, tone }]);
      setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), duration);
    },
    [duration],
  );

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <Icon name={t.tone === 'success' ? 'check' : 'alert'} />
            <p>{t.message}</p>
            <button className="btn btn-ghost btn-icon" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
