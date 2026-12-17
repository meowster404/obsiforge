import React from 'react';

export type ProviderId = 'oci' | 'aws' | 'gcp' | 'azure' | 'tailscale' | 'aternos' | 'local';

interface ProviderIconProps {
  provider: string;
  size?: number;
}

export const ProviderIcon: React.FC<ProviderIconProps> = ({ provider, size = 16 }) => {
  const key = (provider || 'local').toLowerCase();

  switch (key) {
    case 'oci':
      // Oracle Cloud stadium/pill logo
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="Oracle Cloud">
          <rect x="2" y="7" width="20" height="10" rx="5" stroke="#F80000" strokeWidth="2.6" />
        </svg>
      );

    case 'aws':
      // AWS smile arrow + cube mark
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="AWS">
          <path d="M7 9.5L12 6.5L17 9.5V14.5L12 17.5L7 14.5V9.5Z" stroke="#FF9900" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M4.5 18.2C8.5 20.6 15.2 20.6 19.5 18" stroke="#FF9900" strokeWidth="2" strokeLinecap="round" />
          <path d="M18 16.8L20.2 17.7L19.1 19.8" stroke="#FF9900" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'gcp':
      // Google Cloud 4-color cloud mark
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="Google Cloud">
          <path d="M15.8 10.2A4.5 4.5 0 0 0 7.5 8.5" stroke="#EA4335" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M7.5 8.5A4.2 4.2 0 0 0 6.5 16.5" stroke="#4285F4" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M6.5 16.5H16.8" stroke="#34A853" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M16.8 16.5A3.6 3.6 0 0 0 15.8 10.2" stroke="#FBBC05" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );

    case 'azure':
      // Microsoft Azure stylized A-ribbon
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="Microsoft Azure">
          <path d="M13.2 3.5L5.2 18.5H10.1L14.8 9.2L13.2 3.5Z" fill="#0078D4" />
          <path d="M14.1 6.8L10.8 14.3L16.2 18.5H20.5L14.1 6.8Z" fill="#38BDF8" />
        </svg>
      );

    case 'tailscale':
      // Tailscale 3x3 dot-grid mark
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="Tailscale">
          <circle cx="6" cy="6" r="2" fill="#64748B" />
          <circle cx="12" cy="6" r="2" fill="#64748B" />
          <circle cx="18" cy="6" r="2" fill="#64748B" />
          <circle cx="6" cy="12" r="2" fill="#F8FAFC" />
          <circle cx="12" cy="12" r="2" fill="#F8FAFC" />
          <circle cx="18" cy="12" r="2" fill="#F8FAFC" />
          <circle cx="6" cy="18" r="2" fill="#64748B" />
          <circle cx="12" cy="18" r="2" fill="#F8FAFC" />
          <circle cx="18" cy="18" r="2" fill="#64748B" />
        </svg>
      );

    case 'aternos':
      // Aternos stylized A-bolt mark
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="Aternos">
          <path d="M12 3.5L4.5 19.5H8.5L12 11.5L15.5 19.5H19.5L12 3.5Z" fill="#2B87D3" />
          <path d="M9.5 15.5H14.5" stroke="#22C55E" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      );

    default:
      // Local Host monitor/node mark
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="Local Host">
          <rect x="3" y="4.5" width="18" height="12" rx="2" stroke="#94A3B8" strokeWidth="1.9" />
          <path d="M8.5 20H15.5M12 16.5V20" stroke="#94A3B8" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      );
  }
};
