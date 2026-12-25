import React, { useState, useEffect } from 'react';
import { X, Save, Check, Eye, EyeOff } from 'lucide-react';
import { neonAuth, OciGuiConfig } from '../services/neonAuth';
import { ProviderIcon } from './ProviderIcons';

interface ProviderCredentialsModalProps {
  isOpen: boolean;
  providerId: string;
  onClose: () => void;
  onSaved?: (config: OciGuiConfig) => void;
}

const PROVIDER_TITLES: Record<string, string> = {
  oci: 'Oracle Cloud (OCI) Credentials',
  aws: 'AWS EC2 Credentials & Defaults',
  gcp: 'Google Cloud (GCP) Credentials',
  azure: 'Microsoft Azure Credentials',
  tailscale: 'Tailscale Mesh VPN Credentials',
  aternos: 'Aternos Auto-Wake Defaults'
};

const AWS_REGIONS = [
  { id: 'us-east-1', label: 'us-east-1 (N. Virginia)' },
  { id: 'us-east-2', label: 'us-east-2 (Ohio)' },
  { id: 'us-west-2', label: 'us-west-2 (Oregon)' },
  { id: 'ap-south-1', label: 'ap-south-1 (Mumbai)' },
  { id: 'ap-southeast-1', label: 'ap-southeast-1 (Singapore)' },
  { id: 'ap-northeast-1', label: 'ap-northeast-1 (Tokyo)' },
  { id: 'eu-west-1', label: 'eu-west-1 (Ireland)' },
  { id: 'eu-central-1', label: 'eu-central-1 (Frankfurt)' }
];

const AWS_INSTANCE_TYPES = [
  { id: 't3.medium', label: 't3.medium (2 vCPU, 4 GB RAM)' },
  { id: 't3.large', label: 't3.large (2 vCPU, 8 GB RAM)' },
  { id: 'm7i-flex.large', label: 'm7i-flex.large (2 vCPU, 8 GB RAM)' },
  { id: 'm6i.large', label: 'm6i.large (2 vCPU, 8 GB RAM)' },
  { id: 'm7i.large', label: 'm7i.large (2 vCPU, 8 GB RAM)' },
  { id: 'c6g.xlarge', label: 'c6g.xlarge Graviton (4 vCPU, 8 GB RAM)' },
  { id: 'c7i.large', label: 'c7i.large (2 vCPU, 4 GB RAM)' },
  { id: 'r6i.large', label: 'r6i.large (2 vCPU, 16 GB RAM)' }
];

export const ProviderCredentialsModal: React.FC<ProviderCredentialsModalProps> = ({
  isOpen,
  providerId,
  onClose,
  onSaved
}) => {
  const [config, setConfig] = useState<OciGuiConfig>({
    provider: 'oci',
    tenancyOcid: '',
    userOcid: '',
    compartmentOcid: '',
    fingerprint: '',
    region: 'us-ashburn-1',
    privateKeyPem: '',
    instanceIp: '',
    instancePort: 25565,
    tunnelAddress: '',
    cloudTier: 'ampere_a1',
    allocatedRamGb: 24,
    allocatedCpus: 4,
    awsAccessKeyId: '',
    awsInstanceType: 't3.large',
    gcpProjectId: '',
    gcpZone: 'us-central1-a',
    gcpMachineType: 'e2-standard-2',
    azureResourceGroup: 'obsiforge-rg',
    azureLocation: 'eastus',
    azureVmSize: 'Standard_D2s_v5',
    tailscaleIp: '',
    tailscaleHostname: '',
    tailscaleAuthKey: '',
    aternosAddress: '',
    aternosServerUrl: 'https://aternos.org/server/',
    aternosWakeWebhook: ''
  });
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [customAwsRegion, setCustomAwsRegion] = useState(false);
  const [customAwsInstance, setCustomAwsInstance] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    neonAuth.loadOciConfig().then(loaded => {
      if (loaded) {
        const nextRegion = providerId === 'aws' && (!loaded.region || loaded.region === 'us-ashburn-1')
          ? 'us-east-1'
          : loaded.region;
        const nextInstance = loaded.awsInstanceType || 't3.large';
        setConfig(prev => ({ ...prev, ...loaded, region: nextRegion, awsInstanceType: nextInstance }));
        setCustomAwsRegion(Boolean(nextRegion && !AWS_REGIONS.some(r => r.id === nextRegion)));
        setCustomAwsInstance(Boolean(nextInstance && !AWS_INSTANCE_TYPES.some(t => t.id === nextInstance)));
      } else if (providerId === 'aws') {
        setConfig(prev => ({ ...prev, region: 'us-east-1', awsInstanceType: prev.awsInstanceType || 't3.large' }));
        setCustomAwsRegion(false);
        setCustomAwsInstance(false);
      }
    });
  }, [isOpen, providerId]);

  if (!isOpen) return null;

  const handleSave = async () => {
    const ok = await neonAuth.saveOciConfig(config);
    if (ok) {
      if (onSaved) onSaved(config);
      setSaved(true);
      setTimeout(() => {
        setSaved(false);
        onClose();
      }, 900);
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
      zIndex: 10002,
      padding: '16px'
    }}>
      <div className="cli-pane" style={{ width: '540px', maxWidth: '95vw', maxHeight: '88dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: 'var(--shadow-md)' }}>
        <div className="cli-pane-header" style={{ padding: '12px 16px', flexShrink: 0 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
            <ProviderIcon provider={providerId} size={16} />
            {PROVIDER_TITLES[providerId] || 'Provider Credentials'}
          </span>
          <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '4px 7px' }} onClick={onClose} aria-label="Close">
            <X size={13} />
          </button>
        </div>

        <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px', overflowY: 'auto', flex: 1 }}>
          <p className="text-muted" style={{ fontSize: '12px', margin: 0 }}>
            One-time setup: credentials saved here are encrypted and automatically reused across servers using this provider.
          </p>

          {providerId === 'oci' && (
            <>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Tenancy OCID</label>
                <input type="text" className="cli-input" placeholder="ocid1.tenancy.oc1..." value={config.tenancyOcid} onChange={(e) => setConfig({ ...config, tenancyOcid: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>User OCID</label>
                <input type="text" className="cli-input" placeholder="ocid1.user.oc1..." value={config.userOcid} onChange={(e) => setConfig({ ...config, userOcid: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Compartment OCID</label>
                <input type="text" className="cli-input" placeholder="ocid1.compartment.oc1..." value={config.compartmentOcid} onChange={(e) => setConfig({ ...config, compartmentOcid: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>API Key Fingerprint</label>
                  <input type="text" className="cli-input" placeholder="20:3b:97..." value={config.fingerprint} onChange={(e) => setConfig({ ...config, fingerprint: e.target.value })} />
                </div>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Region</label>
                  <input type="text" className="cli-input" placeholder="us-ashburn-1" value={config.region} onChange={(e) => setConfig({ ...config, region: e.target.value })} />
                </div>
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>API Private Key (PEM)</label>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input type={showKey ? 'text' : 'password'} className="cli-input" placeholder="-----BEGIN RSA PRIVATE KEY-----" value={config.privateKeyPem} onChange={(e) => setConfig({ ...config, privateKeyPem: e.target.value })} />
                  <button type="button" className="cli-btn cli-btn-muted" style={{ padding: '0 10px' }} onClick={() => setShowKey(!showKey)} aria-label="Toggle key visibility">
                    {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
              </div>
            </>
          )}

          {providerId === 'aws' && (
            <>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>AWS Access Key ID (Optional)</label>
                <input type="text" className="cli-input" placeholder="AKIA... (leave blank to use AWS CLI profile)" value={config.awsAccessKeyId || ''} onChange={(e) => setConfig({ ...config, awsAccessKeyId: e.target.value })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>AWS Secret Access Key (Optional)</label>
                <input type="password" className="cli-input" placeholder="Secret access key (leave blank to use AWS CLI profile)" value={config.awsSecretAccessKey || ''} onChange={(e) => setConfig({ ...config, awsSecretAccessKey: e.target.value })} />
              </div>
              <p className="text-muted" style={{ fontSize: '10.5px', margin: 0 }}>Leave both key fields blank if you already signed in via <code>aws configure</code>. AWS CLI must be installed for authentication validation and AWS operations.</p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default AWS Region</label>
                  <select
                    className="cli-select"
                    style={{ width: '100%' }}
                    value={customAwsRegion ? '__custom__' : (AWS_REGIONS.some(r => r.id === config.region) ? config.region : 'us-east-1')}
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setCustomAwsRegion(true);
                      } else {
                        setCustomAwsRegion(false);
                        setConfig({ ...config, region: e.target.value });
                      }
                    }}
                  >
                    {AWS_REGIONS.map(r => (
                      <option key={r.id} value={r.id}>{r.label}</option>
                    ))}
                    <option value="__custom__">Custom region...</option>
                  </select>
                  {customAwsRegion && (
                    <input
                      type="text"
                      className="cli-input"
                      style={{ marginTop: '6px' }}
                      placeholder="e.g. me-south-1"
                      value={config.region}
                      onChange={(e) => setConfig({ ...config, region: e.target.value })}
                    />
                  )}
                </div>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Instance Type</label>
                  <select
                    className="cli-select"
                    style={{ width: '100%' }}
                    value={customAwsInstance ? '__custom__' : (AWS_INSTANCE_TYPES.some(t => t.id === config.awsInstanceType) ? config.awsInstanceType : 't3.large')}
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setCustomAwsInstance(true);
                      } else {
                        setCustomAwsInstance(false);
                        setConfig({ ...config, awsInstanceType: e.target.value });
                      }
                    }}
                  >
                    {AWS_INSTANCE_TYPES.map(t => (
                      <option key={t.id} value={t.id}>{t.label}</option>
                    ))}
                    <option value="__custom__">Custom instance type...</option>
                  </select>
                  {customAwsInstance && (
                    <input
                      type="text"
                      className="cli-input"
                      style={{ marginTop: '6px' }}
                      placeholder="e.g. m7i-flex.xlarge"
                      value={config.awsInstanceType || ''}
                      onChange={(e) => setConfig({ ...config, awsInstanceType: e.target.value })}
                    />
                  )}
                </div>
              </div>
            </>
          )}

          {providerId === 'gcp' && (
            <>
              <p className="text-muted" style={{ fontSize: '10.5px', margin: 0 }}>Sign in with <code>gcloud auth login</code> and set the project with <code>gcloud config set project YOUR_PROJECT_ID</code>. ObsiForge verifies the active CLI account before continuing.</p>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>GCP Project ID</label>
                <input type="text" className="cli-input" placeholder="my-minecraft-project" value={config.gcpProjectId || ''} onChange={(e) => setConfig({ ...config, gcpProjectId: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Zone</label>
                  <input type="text" className="cli-input" placeholder="us-central1-a" value={config.gcpZone || 'us-central1-a'} onChange={(e) => setConfig({ ...config, gcpZone: e.target.value })} />
                </div>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Machine Type</label>
                  <input type="text" className="cli-input" placeholder="e2-standard-2" value={config.gcpMachineType || 'e2-standard-2'} onChange={(e) => setConfig({ ...config, gcpMachineType: e.target.value })} />
                </div>
              </div>
            </>
          )}

          {providerId === 'azure' && (
            <>
              <p className="text-muted" style={{ fontSize: '10.5px', margin: 0 }}>Sign in with <code>az login</code>. ObsiForge checks the active Azure CLI account before continuing.</p>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Resource Group</label>
                <input type="text" className="cli-input" placeholder="obsiforge-rg" value={config.azureResourceGroup || ''} onChange={(e) => setConfig({ ...config, azureResourceGroup: e.target.value })} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Location</label>
                  <input type="text" className="cli-input" placeholder="eastus" value={config.azureLocation || 'eastus'} onChange={(e) => setConfig({ ...config, azureLocation: e.target.value })} />
                </div>
                <div>
                  <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default VM Size</label>
                  <input type="text" className="cli-input" placeholder="Standard_D2s_v5" value={config.azureVmSize || 'Standard_D2s_v5'} onChange={(e) => setConfig({ ...config, azureVmSize: e.target.value })} />
                </div>
              </div>
            </>
          )}

          {providerId === 'tailscale' && (
            <>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Tailscale Auth Key</label>
                <input type="password" className="cli-input" placeholder="tskey-auth-..." value={config.tailscaleAuthKey || ''} onChange={(e) => setConfig({ ...config, tailscaleAuthKey: e.target.value.trim() })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Tailnet MagicDNS Hostname</label>
                <input type="text" className="cli-input" placeholder="mc-node.tailnet.ts.net" value={config.tailscaleHostname || ''} onChange={(e) => setConfig({ ...config, tailscaleHostname: e.target.value.trim() })} />
              </div>
            </>
          )}

          {providerId === 'aternos' && (
            <>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Default Aternos Control Panel URL</label>
                <input type="text" className="cli-input" placeholder="https://aternos.org/server/" value={config.aternosServerUrl || ''} onChange={(e) => setConfig({ ...config, aternosServerUrl: e.target.value.trim() })} />
              </div>
              <div>
                <label style={{ fontSize: '11.5px', color: 'var(--muted-text)', display: 'block', marginBottom: '4px' }}>Wake Webhook URL (Optional)</label>
                <input type="text" className="cli-input" placeholder="https://..." value={config.aternosWakeWebhook || ''} onChange={(e) => setConfig({ ...config, aternosWakeWebhook: e.target.value.trim() })} />
              </div>
            </>
          )}
        </div>

        <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)', background: 'var(--bg-elevated)', display: 'flex', justifyContent: 'flex-end', gap: '8px', flexShrink: 0 }}>
          <button type="button" className="cli-btn cli-btn-muted" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="cli-btn" onClick={handleSave}>
            {saved ? <Check size={13} /> : <Save size={13} />} {saved ? 'Saved' : 'Save Credentials'}
          </button>
        </div>
      </div>
    </div>
  );
};
