import React, { useState, useEffect } from 'react';
import { X, CheckCircle2, Download, Cpu, Cloud, ArrowRight, Sparkles } from 'lucide-react';
import { JavaRuntime } from '../types/electron';

interface SetupWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenCloudSetup: () => void;
  onOpenCreateServer: () => void;
}

export const SetupWizardModal: React.FC<SetupWizardModalProps> = ({
  isOpen,
  onClose,
  onOpenCloudSetup,
  onOpenCreateServer
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [runtimes, setRuntimes] = useState<JavaRuntime[]>([]);
  const [installingJava, setInstallingJava] = useState(false);
  const [installMsg, setInstallMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    window.mcServerAPI?.detectJavaRuntimes?.().then(setRuntimes).catch(() => { });
  }, [isOpen]);

  if (!isOpen) return null;

  const handleInstallPortable = async (ver: number) => {
    setInstallingJava(true);
    setInstallMsg(`Downloading & extracting Portable Adoptium Java ${ver}...`);
    const res = await window.mcServerAPI.installPortableJava(ver);
    setInstallingJava(false);
    setInstallMsg(res.message || (res.success ? `Java ${ver} installed.` : 'Installation failed.'));
    if (res.success) {
      window.mcServerAPI?.detectJavaRuntimes?.().then(setRuntimes).catch(() => { });
    }
  };

  return (
    <div style={{
      position: 'fixed',
      inset: 0,
      background: 'rgba(6, 7, 10, 0.82)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 10000,
      padding: '16px'
    }}>
      <div className="cli-pane" style={{ width: '580px', maxWidth: '100%', boxShadow: 'var(--shadow-md)' }}>
        {/* Custom Installer Header */}
        <div className="cli-pane-header" style={{ padding: '14px 18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <img src="./obsiforge-icon.svg" alt="ObsiForge" style={{ width: '22px', height: '22px' }} />
            <div>
              <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>
                ObsiForge Setup &amp; Runtime Installer
              </div>
              <div style={{ fontSize: '11px', color: 'var(--muted-text)' }}>
                v2.1.1b · Step {step} of 3
              </div>
            </div>
          </div>
          <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 8px' }} onClick={onClose} aria-label="Close setup wizard">
            <X size={14} />
          </button>
        </div>

        {/* Step Progress Strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px', padding: '12px 18px 0 18px' }}>
          {[1, 2, 3].map(n => (
            <div key={n} style={{
              height: '4px',
              borderRadius: '999px',
              background: step >= n ? 'var(--accent)' : 'var(--border)',
              transition: 'background-color 150ms ease-out'
            }} />
          ))}
        </div>

        {/* Step Content */}
        <div style={{ padding: '20px 18px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {step === 1 && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '34px', height: '34px', borderRadius: '999px', background: 'var(--amethyst-soft)', color: 'var(--amethyst)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Cpu size={17} />
                </div>
                <div>
                  <h3 style={{ fontSize: '14px', fontWeight: 700 }}>Java Runtime Environment</h3>
                  <p className="text-muted" style={{ fontSize: '12px' }}>
                    {runtimes.length > 0
                      ? `Detected ${runtimes.length} Java runtime(s) on your system.`
                      : 'Java is installed automatically for each server based on the Minecraft version you choose. Optional shared runtimes:'}
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {[25, 21, 17, 8].map(v => (
                  <button
                    key={v}
                    type="button"
                    className={v === 21 ? 'cli-btn' : 'cli-btn cli-btn-muted'}
                    disabled={installingJava}
                    onClick={() => handleInstallPortable(v)}
                  >
                    <Download size={13} /> Install Portable Java {v}
                  </button>
                ))}
              </div>

              {installMsg && (
                <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-input)', border: '1px solid var(--border)', fontSize: '12px', color: 'var(--primary)' }}>
                  {installMsg}
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{ width: '34px', height: '34px', borderRadius: '999px', background: 'var(--accent-soft)', color: 'var(--accent)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Cloud size={17} />
                </div>
                <div>
                  <h3 style={{ fontSize: '14px', fontWeight: 700 }}>Multi-Service Hosting Setup</h3>
                  <p className="text-muted" style={{ fontSize: '12px' }}>
                    ObsiForge supports Local Hosting, Oracle OCI, AWS EC2, GCP, Azure, Tailscale Mesh VPN, and Aternos Auto-Wake.
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="cli-btn cli-btn-secondary"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => {
                  onClose();
                  onOpenCloudSetup();
                }}
              >
                Open Cloud &amp; Tunnels Config <ArrowRight size={13} />
              </button>
            </>
          )}

          {step === 3 && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '10px', padding: '10px 0' }}>
              <CheckCircle2 size={36} color="var(--primary)" />
              <h3 style={{ fontSize: '15px', fontWeight: 700 }}>ObsiForge v2.1.1b is Ready</h3>
              <p className="text-muted" style={{ fontSize: '12px', maxWidth: '420px' }}>
                Your runtime and control plane are ready. Launch your first Minecraft server node now.
              </p>
              <button
                type="button"
                className="cli-btn"
                onClick={() => {
                  onClose();
                  onOpenCreateServer();
                }}
              >
                <Sparkles size={14} /> Create First Server
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{
          padding: '12px 18px',
          borderTop: '1px solid var(--border)',
          background: 'var(--bg-elevated)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center'
        }}>
          <button
            type="button"
            className="cli-btn cli-btn-muted"
            onClick={() => step > 1 ? setStep((step - 1) as 1 | 2) : onClose()}
          >
            {step > 1 ? 'Back' : 'Skip'}
          </button>
          {step < 3 ? (
            <button type="button" className="cli-btn" onClick={() => setStep((step + 1) as 2 | 3)}>
              Next <ArrowRight size={13} />
            </button>
          ) : (
            <button type="button" className="cli-btn cli-btn-muted" onClick={onClose}>
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
