import React, { useState, useEffect } from 'react';
import { AlertTriangle, HelpCircle, X } from 'lucide-react';
import { DialogRequest, subscribeDialog, resolveActiveDialog } from '../utils/dialog';

export const CustomDialogModal: React.FC = () => {
  const [req, setReq] = useState<DialogRequest | null>(null);
  const [inputValue, setInputValue] = useState('');

  useEffect(() => {
    return subscribeDialog((next) => {
      setReq(next);
      setInputValue(next?.defaultValue || '');
    });
  }, []);

  if (!req) return null;

  const handleConfirm = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (req.kind === 'prompt') {
      resolveActiveDialog(inputValue.trim() || null);
    } else {
      resolveActiveDialog(true);
    }
  };

  const handleCancel = () => {
    resolveActiveDialog(req.kind === 'prompt' ? null : false);
  };

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'rgba(6, 7, 10, 0.82)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 100000,
      padding: '16px'
    }}>
      <div className="cli-pane" style={{ width: '440px', maxWidth: '95vw', boxShadow: 'var(--shadow-md)' }}>
        <div className="cli-pane-header" style={{ padding: '12px 16px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
            {req.danger ? <AlertTriangle size={15} color="var(--error)" /> : <HelpCircle size={15} color="var(--amethyst)" />}
            {req.title}
          </span>
          <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 7px' }} onClick={handleCancel} aria-label="Close">
            <X size={13} />
          </button>
        </div>

        <form onSubmit={handleConfirm}>
          <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <p style={{ fontSize: '13px', color: 'var(--text-primary)', lineHeight: 1.5, whiteSpace: 'pre-line', margin: 0 }}>
              {req.message}
            </p>
            {req.kind === 'prompt' && (
              <input
                type="text"
                className="cli-input"
                placeholder={req.placeholder}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                autoFocus
              />
            )}
          </div>

          <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)', background: 'var(--bg-elevated)', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button type="button" className="cli-btn cli-btn-muted" onClick={handleCancel}>
              {req.cancelLabel || 'Cancel'}
            </button>
            <button type="submit" className={`cli-btn ${req.danger ? 'cli-btn-danger' : ''}`}>
              {req.confirmLabel || 'Confirm'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
