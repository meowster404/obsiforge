import React, { useState, useEffect, useRef } from 'react';
import { ServerConfig, ServerLog } from '../types/electron';
import { getLineColor, getLogLevel } from '../utils/ansi';
import { Send, Download, Trash2, ArrowDownCircle, Copy, Check } from 'lucide-react';
import { notifyError } from '../utils/toast';

interface ConsoleViewProps {
  server: ServerConfig | null;
  logs: ServerLog[];
  onSendCommand: (command: string) => void;
  onClearLogs: () => void;
}

export const ConsoleView: React.FC<ConsoleViewProps> = ({
  server,
  logs,
  onSendCommand,
  onClearLogs
}) => {
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [filterLevel, setFilterLevel] = useState<'ALL' | 'INFO' | 'WARN' | 'ERROR'>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState<'logs' | 'errors' | null>(null);
  const copyFeedbackTimer = useRef<number | null>(null);

  const consoleEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom
  useEffect(() => {
    if (autoScroll) {
      consoleEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, autoScroll]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = command.trim();
    if (!trimmed) return;
    onSendCommand(trimmed);
    setHistory(prev => [...prev, trimmed]);
    setHistoryIndex(-1);
    setCommand('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const nextIndex = historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(nextIndex);
      setCommand(history[nextIndex]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIndex === -1) return;
      const nextIndex = historyIndex + 1;
      if (nextIndex >= history.length) {
        setHistoryIndex(-1);
        setCommand('');
      } else {
        setHistoryIndex(nextIndex);
        setCommand(history[nextIndex]);
      }
    }
  };

  const handleExportLogs = () => {
    const text = logs.map(l => `[${new Date(l.timestamp).toLocaleTimeString()}] ${l.line}`).join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${server?.name || 'server'}_console_${Date.now()}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyToClipboard = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopyLogs = async (kind: 'logs' | 'errors') => {
    const items = kind === 'errors'
      ? logs.filter(item => getLogLevel(item.line) === 'ERROR')
      : filteredLogs;
    const text = items.map(l => `[${new Date(l.timestamp).toLocaleTimeString()}] ${l.line}`).join('\n');
    const ok = await copyToClipboard(`ObsiForge Console (${server?.name || 'server'}) — ${new Date().toISOString()}\n${text}`);
    if (!ok) {
      notifyError('Could not copy console logs to clipboard.');
      return;
    }
    setCopied(kind);
    if (copyFeedbackTimer.current !== null) window.clearTimeout(copyFeedbackTimer.current);
    copyFeedbackTimer.current = window.setTimeout(() => {
      setCopied(null);
      copyFeedbackTimer.current = null;
    }, 1800);
  };

  const errorLogCount = logs.filter(item => getLogLevel(item.line) === 'ERROR').length;

  const filteredLogs = logs.filter(item => {
    if (filterLevel !== 'ALL') {
      const lvl = getLogLevel(item.line);
      if (lvl !== filterLevel) return false;
    }
    if (searchTerm) {
      if (!item.line.toLowerCase().includes(searchTerm.toLowerCase())) return false;
    }
    return true;
  });

  const quickCommands = [
    'save-all',
    'list',
    'tps',
    'weather clear',
    'time set day',
    'gamerule keepInventory true',
    'whitelist list',
    'reload'
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', flex: 1, background: 'var(--bg-main)' }}>
      {/* Console Toolbar */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '6px 12px',
        borderBottom: '1px solid var(--border)',
        background: 'var(--bg-elevated)',
        gap: '10px',
        flexWrap: 'wrap'
      }}>
        {/* Left: Filter Level */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span className="text-muted" style={{ fontSize: '11px', fontWeight: 600 }}>Filter:</span>
          {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map(lvl => (
            <button
              key={lvl}
              onClick={() => setFilterLevel(lvl)}
              style={{
                background: filterLevel === lvl ? 'var(--accent)' : 'var(--bg-input)',
                color: filterLevel === lvl ? '#ffffff' : 'var(--muted-text)',
                border: `1px solid ${filterLevel === lvl ? 'var(--accent)' : 'var(--border)'}`,
                borderRadius: 'var(--radius-sm)',
                padding: '3px 9px',
                fontSize: '11px',
                cursor: 'pointer',
                fontWeight: filterLevel === lvl ? 600 : 500
              }}
            >
              {lvl}
            </button>
          ))}
        </div>

        {/* Search */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: 1, maxWidth: '280px' }}>
          <span className="text-muted" style={{ fontSize: '11px' }}>GREP:</span>
          <input
            type="text"
            className="cli-input"
            style={{ padding: '3px 8px', fontSize: '11px' }}
            placeholder="Search console logs..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>

        {/* Right: Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            onClick={() => setAutoScroll(!autoScroll)}
            className="cli-btn cli-btn-muted"
            style={{ padding: '3px 8px', fontSize: '11px' }}
            title="Toggle autoscroll"
          >
            <ArrowDownCircle size={12} /> {autoScroll ? 'Autoscroll: On' : 'Autoscroll: Off'}
          </button>
          {errorLogCount > 0 && (
            <button
              onClick={() => handleCopyLogs('errors')}
              className="cli-btn cli-btn-muted"
              style={{ padding: '4px 9px', fontSize: '11px', color: copied === 'errors' ? 'var(--primary)' : 'var(--error, #ff5555)', borderColor: copied === 'errors' ? 'var(--primary)' : undefined }}
              title="Copy all error lines to share with an AI agent or developer"
            >
              {copied === 'errors' ? <Check size={12} /> : <Copy size={12} />}
              {copied === 'errors' ? 'Copied!' : `Copy Errors (${errorLogCount})`}
            </button>
          )}
          <button
            onClick={() => handleCopyLogs('logs')}
            className="cli-btn cli-btn-muted"
            style={{ padding: '4px 9px', fontSize: '11px' }}
            title="Copy the visible console logs to clipboard"
          >
            {copied === 'logs' ? <Check size={12} /> : <Copy size={12} />}
            {copied === 'logs' ? 'Copied!' : 'Copy Logs'}
          </button>
          <button
            onClick={handleExportLogs}
            className="cli-btn cli-btn-muted"
            style={{ padding: '4px 9px', fontSize: '11px' }}
            title="Export logs to file"
          >
            <Download size={12} /> Export
          </button>
          <button
            onClick={onClearLogs}
            className="cli-btn cli-btn-muted"
            style={{ padding: '4px 9px', fontSize: '11px' }}
            title="Clear display buffer"
          >
            <Trash2 size={12} /> Clear
          </button>
        </div>
      </div>

      {/* Log Output Area */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '12px',
          background: 'var(--bg-input)',
          fontFamily: 'var(--font-mono)',
          fontSize: '12px',
          lineHeight: '1.5',
          borderBottom: '1px solid var(--border)'
        }}
      >
        {filteredLogs.length === 0 ? (
          <div className="text-muted" style={{ padding: '20px', textAlign: 'center' }}>
            &gt; SYSTEM CONSOLE BUFFER READY. WAITING FOR SERVER PROCESS OUTPUT...
          </div>
        ) : (
          filteredLogs.map((log, index) => {
            const timeStr = new Date(log.timestamp).toLocaleTimeString();
            const color = getLineColor(log.line);
            return (
              <div key={index} style={{ color, wordBreak: 'break-all', marginBottom: '2px' }}>
                <span className="text-muted" style={{ marginRight: '8px', opacity: 0.6 }}>[{timeStr}]</span>
                <span>{log.line}</span>
              </div>
            );
          })
        )}
        <div ref={consoleEndRef} />
      </div>

      {/* Quick Command Chips */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        padding: '4px 12px',
        background: 'var(--bg-pane)',
        borderBottom: '1px solid var(--border)',
        overflowX: 'auto'
      }}>
        <span className="text-muted" style={{ fontSize: '10px', fontWeight: 600 }}>Macros:</span>
        {quickCommands.map(cmd => (
          <button
            key={cmd}
            onClick={() => onSendCommand(cmd)}
            className="pill-chip"
            style={{ padding: '2px 9px', fontSize: '11px' }}
          >
            /{cmd}
          </button>
        ))}
      </div>

      {/* Interactive Command Input Form */}
      <form
        onSubmit={handleSend}
        style={{
          display: 'flex',
          alignItems: 'center',
          padding: '10px 14px',
          background: 'var(--bg-elevated)',
          gap: '10px'
        }}
      >
        <span style={{ color: 'var(--amethyst)', fontFamily: 'var(--font-mono)', fontWeight: 600, fontSize: '12px', whiteSpace: 'nowrap' }}>
          {server?.name?.toLowerCase().replace(/\s+/g, '_') || 'node'}:~$
        </span>
        <input
          type="text"
          list="obsiforge-cmd-autocomplete"
          className="cli-input"
          style={{ flex: 1, padding: '7px 10px', fontSize: '12px' }}
          placeholder="Type Minecraft command (e.g. op Steve, weather clear, gamerule keepInventory true, save-all)..."
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={handleKeyDown}
          autoFocus
        />
        <datalist id="obsiforge-cmd-autocomplete">
          {quickCommands.map(c => <option key={c} value={c} />)}
          <option value="op " />
          <option value="deop " />
          <option value="kick " />
          <option value="ban " />
          <option value="say " />
          <option value="difficulty normal" />
          <option value="difficulty hard" />
          <option value="stop" />
        </datalist>
        <button
          type="submit"
          className="cli-btn"
          style={{ fontWeight: 700 }}
          disabled={!server || !['running', 'starting'].includes(server.status || '')}
        >
          <Send size={13} /> Execute
        </button>
      </form>
    </div>
  );
};
