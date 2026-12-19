import React, { useEffect, useState } from 'react';
import { Check, CheckCircle, AlertTriangle, Copy, Cpu, X } from 'lucide-react';

export interface DownloadProgressState {
  isOpen: boolean;
  status: 'idle' | 'resolving' | 'downloading' | 'completed' | 'error';
  engine: string;
  mcVersion: string;
  jarName?: string;
  downloadedBytes?: number;
  totalBytes?: number;
  speedMBps?: number;
  percent: number;
  error?: string;
}

interface DownloadProgressModalProps {
  state: DownloadProgressState;
  onClose: () => void;
}

export const DownloadProgressModal: React.FC<DownloadProgressModalProps> = ({
  state,
  onClose
}) => {
  const { isOpen, status, engine, mcVersion, jarName, downloadedBytes = 0, totalBytes = 0, speedMBps, percent, error } = state;
  const [copiedError, setCopiedError] = useState(false);

  const handleCopyError = async () => {
    const message = `ObsiForge engine download error\nEngine: ${engine} ${mcVersion}\nTime: ${new Date().toISOString()}\nError: ${error || 'An error occurred during binary acquisition.'}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = message;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedError(true);
      window.setTimeout(() => setCopiedError(false), 1800);
    } catch {}
  };

  useEffect(() => {
    if (status === 'completed') {
      const timer = setTimeout(() => {
        onClose();
      }, 2200);
      return () => clearTimeout(timer);
    }
  }, [status, onClose]);

  if (!isOpen) return null;

  const formatMb = (bytes: number) => {
    return (bytes / (1024 * 1024)).toFixed(1);
  };

  const displayPercent = Math.max(0, Math.min(100, percent >= 0 ? percent : 50));

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'rgba(6, 7, 10, 0.82)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 10005,
      padding: '20px'
    }}>
      <div className="cli-pane" style={{
        width: '540px',
        maxWidth: '95vw',
        boxShadow: 'var(--shadow-md)'
      }}>
        {/* Header */}
        <div className="cli-pane-header" style={{ padding: '12px 16px' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px', color: status === 'completed' ? 'var(--primary)' : 'var(--text-primary)' }}>
            <Cpu size={14} color={status === 'completed' ? 'var(--primary)' : 'var(--amethyst)'} />
            <span style={{ fontWeight: 700, fontSize: '13px' }}>Engine Binary Download</span>
          </span>
          {(status === 'completed' || status === 'error') && (
            <button className="cli-btn cli-btn-muted" style={{ padding: '1px 6px' }} onClick={onClose}>
              <X size={12} />
            </button>
          )}
        </div>

        {/* Content Body */}
        <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Target Metadata Card */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px 14px' }}>
            <div>
              <div style={{ fontSize: '10px', color: 'var(--muted-text)', fontWeight: 700 }}>TARGET ENGINE PAYLOAD:</div>
              <div style={{ fontSize: '14px', fontWeight: 900, color: 'var(--primary)', marginTop: '2px' }}>
                {engine.toUpperCase()} {mcVersion}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '10px', color: 'var(--muted-text)', fontWeight: 700 }}>DESTINATION:</div>
              <code style={{ fontSize: '11px', color: 'var(--cyan)' }}>{jarName || 'server.jar'}</code>
            </div>
          </div>

          {/* Progress Bar Container */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', fontSize: '11px' }}>
              <span className="text-muted" style={{ fontWeight: 700 }}>
                {status === 'resolving' && '> RESOLVING OFFICIAL API METADATA...'}
                {status === 'downloading' && '> STREAMING JAR ARTIFACT...'}
                {status === 'completed' && '✓ DOWNLOAD VERIFIED & PERSISTED'}
                {status === 'error' && '✗ STREAM INTERRUPTED'}
              </span>
              <span style={{
                fontWeight: 900,
                color: status === 'completed' ? 'var(--primary)' : status === 'error' ? 'var(--error)' : 'var(--cyan)',
                fontFamily: 'monospace',
                fontSize: '13px'
              }}>
                {status === 'completed' ? '100%' : `${displayPercent}%`}
              </span>
            </div>

            {/* Progress Bar Track */}
            <div style={{
              width: '100%',
              height: '12px',
              background: 'var(--bg-input)',
              border: '1px solid var(--border)',
              borderRadius: '999px',
              padding: '2px',
              position: 'relative',
              overflow: 'hidden'
            }}>
              <div style={{
                height: '100%',
                borderRadius: '999px',
                width: `${displayPercent}%`,
                background: status === 'error'
                  ? 'var(--error-strong)'
                  : status === 'completed'
                    ? 'var(--primary)'
                    : 'linear-gradient(90deg, var(--accent) 0%, var(--accent-light) 100%)',
                transition: 'width 0.25s ease-out'
              }} />
            </div>

            {/* Bytes Transferred readout */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px', fontSize: '10px', color: 'var(--muted-text)' }}>
              <span>
                {totalBytes > 0 
                  ? `${formatMb(downloadedBytes)} MB / ${formatMb(totalBytes)} MB` 
                  : downloadedBytes > 0 
                    ? `${formatMb(downloadedBytes)} MB transferred` 
                    : 'Awaiting first chunk...'}
              </span>
              <span>
                {status === 'downloading' && (typeof speedMBps === 'number' && speedMBps > 0 ? `${speedMBps.toFixed(2)} MB/s` : 'STREAMING...')}
                {status === 'completed' && 'READY TO INITIATE'}
              </span>
            </div>
          </div>

          {/* Status Message or Error */}
          {status === 'error' && (
            <div style={{ padding: '8px 12px', background: 'rgba(255, 51, 51, 0.12)', border: '1px solid var(--error)', color: 'var(--error)', fontSize: '11px', display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span style={{ flex: 1, wordBreak: 'break-word' }}>{error || 'An error occurred during binary acquisition.'}</span>
              <button
                type="button"
                className="cli-btn cli-btn-muted"
                style={{ padding: '2px 7px', fontSize: '10px', flexShrink: 0, color: copiedError ? 'var(--primary)' : 'var(--error)' }}
                onClick={handleCopyError}
                title="Copy this error message to share with an AI agent or developer"
              >
                {copiedError ? <Check size={11} /> : <Copy size={11} />}
                {copiedError ? 'Copied!' : 'Copy'}
              </button>
            </div>
          )}

          {status === 'completed' && (
            <div style={{ padding: '8px 12px', background: 'rgba(51, 255, 0, 0.1)', border: '1px solid var(--primary)', color: 'var(--primary)', fontSize: '11px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CheckCircle size={14} />
              <span>Official server jar download successful. Closing popup...</span>
            </div>
          )}

          {/* Footer Control */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginTop: '4px' }}>
            {status === 'completed' ? (
              <>
                <span />
                <button className="cli-btn" style={{ fontWeight: 700, padding: '6px 16px' }} onClick={onClose}>
                  Ready — Close
                </button>
              </>
            ) : status === 'error' ? (
              <>
                <span />
                <button className="cli-btn cli-btn-danger" style={{ fontWeight: 700, padding: '6px 16px' }} onClick={onClose}>
                  Dismiss Error
                </button>
              </>
            ) : (
              <>
                <span className="text-muted" style={{ fontSize: '11px', fontStyle: 'italic' }}>
                  Please wait while the server binary is provisioned...
                </span>
                <button
                  type="button"
                  className="cli-btn cli-btn-danger"
                  style={{ padding: '5px 12px', fontSize: '11.5px' }}
                  onClick={() => {
                    window.mcServerAPI?.cancelServerCreation?.();
                  }}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
