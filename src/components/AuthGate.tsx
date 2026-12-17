import React, { useState, useEffect } from 'react';
import { neonAuth, ObsiUser } from '../services/neonAuth';
import { LogIn, UserPlus, CheckCircle, AlertTriangle } from 'lucide-react';

interface AuthGateProps {
  onAuthenticated: (user: ObsiUser) => void;
  initialMode?: 'register' | 'login' | 'oci_onboarding';
}

export const AuthGate: React.FC<AuthGateProps> = ({ onAuthenticated, initialMode = 'login' }) => {
  const [authMode, setAuthMode] = useState<'register' | 'login'>(initialMode === 'register' ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  useEffect(() => {
    if (neonAuth.isNeonConfigured()) {
      neonAuth.initializeSchema().catch(() => {});
    }
  }, []);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setStatusMsg(null);
    try {
      const res = await neonAuth.registerUser(username, email, password);
      setLoading(false);
      if (res.success && res.user) {
        setStatusMsg({ type: 'success', text: `Welcome, ${res.user.username}!` });
        setTimeout(() => onAuthenticated(res.user!), 400);
      } else {
        setStatusMsg({ type: 'error', text: res.message || 'Registration failed.' });
      }
    } catch (err: any) {
      setLoading(false);
      setStatusMsg({ type: 'error', text: err.message || 'Error creating account.' });
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setStatusMsg(null);
    try {
      const res = await neonAuth.loginUser(username, password);
      setLoading(false);
      if (res.success && res.user) {
        setStatusMsg({ type: 'success', text: `Signed in as ${res.user.username}` });
        setTimeout(() => onAuthenticated(res.user!), 400);
      } else {
        setStatusMsg({ type: 'error', text: res.message || 'Invalid credentials.' });
      }
    } catch (err: any) {
      setLoading(false);
      setStatusMsg({ type: 'error', text: err.message || 'Login error.' });
    }
  };

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'var(--bg-main)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 99999,
      padding: '20px'
    }}>
      <div className="cli-pane" style={{ width: '400px', maxWidth: '100%', padding: '28px', gap: '20px', boxShadow: 'var(--shadow-md)' }}>
        {/* Minimal Brand Header */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '8px' }}>
          <img src="./obsiforge-icon.svg" alt="ObsiForge" style={{ width: '40px', height: '40px' }} />
          <h1 style={{ fontSize: '18px', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>
            {authMode === 'login' ? 'Sign in to ObsiForge' : 'Create Admin Account'}
          </h1>
          <p className="text-muted" style={{ fontSize: '12px', margin: 0 }}>
            {authMode === 'login' ? 'Manage your Minecraft server fleet' : 'Set up your cluster owner account'}
          </p>
        </div>

        {statusMsg && (
          <div style={{
            padding: '9px 12px',
            borderRadius: 'var(--radius-sm)',
            background: statusMsg.type === 'error' ? 'var(--error-soft)' : 'var(--primary-soft)',
            border: '1px solid var(--border)',
            color: statusMsg.type === 'error' ? 'var(--error)' : 'var(--primary)',
            fontSize: '12px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}>
            {statusMsg.type === 'error' ? <AlertTriangle size={14} /> : <CheckCircle size={14} />}
            <span>{statusMsg.text}</span>
          </div>
        )}

        {authMode === 'login' ? (
          <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div>
              <label htmlFor="auth-user" style={{ fontSize: '12px', fontWeight: 500, display: 'block', marginBottom: '5px', color: 'var(--muted-text)' }}>
                Username or email
              </label>
              <input
                id="auth-user"
                type="text"
                className="cli-input"
                placeholder="Enter username or email"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div>
              <label htmlFor="auth-pass" style={{ fontSize: '12px', fontWeight: 500, display: 'block', marginBottom: '5px', color: 'var(--muted-text)' }}>
                Password
              </label>
              <input
                id="auth-pass"
                type="password"
                className="cli-input"
                placeholder="Enter password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            <button type="submit" className="cli-btn" style={{ width: '100%', justifyContent: 'center', padding: '9px' }} disabled={loading}>
              <LogIn size={14} /> {loading ? 'Signing in...' : 'Sign In'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRegister} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div>
              <label htmlFor="reg-user" style={{ fontSize: '12px', fontWeight: 500, display: 'block', marginBottom: '5px', color: 'var(--muted-text)' }}>
                Username
              </label>
              <input
                id="reg-user"
                type="text"
                className="cli-input"
                placeholder="e.g. ServerAdmin"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                autoFocus
              />
            </div>

            <div>
              <label htmlFor="reg-email" style={{ fontSize: '12px', fontWeight: 500, display: 'block', marginBottom: '5px', color: 'var(--muted-text)' }}>
                Email
              </label>
              <input
                id="reg-email"
                type="email"
                className="cli-input"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>

            <div>
              <label htmlFor="reg-pass" style={{ fontSize: '12px', fontWeight: 500, display: 'block', marginBottom: '5px', color: 'var(--muted-text)' }}>
                Password
              </label>
              <input
                id="reg-pass"
                type="password"
                className="cli-input"
                placeholder="Minimum 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                minLength={8}
                required
              />
            </div>

            <button type="submit" className="cli-btn" style={{ width: '100%', justifyContent: 'center', padding: '9px' }} disabled={loading}>
              <UserPlus size={14} /> {loading ? 'Creating...' : 'Create Account'}
            </button>
          </form>
        )}

        <div style={{ textAlign: 'center', fontSize: '12px', color: 'var(--muted-text)', borderTop: '1px solid var(--border)', paddingTop: '14px' }}>
          {authMode === 'login' ? (
            <>
              New to ObsiForge?{' '}
              <button
                type="button"
                onClick={() => { setAuthMode('register'); setStatusMsg(null); }}
                style={{ background: 'none', border: 'none', color: 'var(--amethyst)', cursor: 'pointer', fontWeight: 500, fontSize: '12px' }}
              >
                Create admin account
              </button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => { setAuthMode('login'); setStatusMsg(null); }}
                style={{ background: 'none', border: 'none', color: 'var(--amethyst)', cursor: 'pointer', fontWeight: 500, fontSize: '12px' }}
              >
                Sign in
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
