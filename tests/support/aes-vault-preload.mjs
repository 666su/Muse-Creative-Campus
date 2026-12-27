// Local sandboxed verification helper only.
//
// The normal Windows runtime encrypts office fields with DPAPI by spawning a
// PowerShell helper. In restricted environments that spawn is denied, so this
// preload selects the already-supported cross-platform AES-GCM vault path
// (key file via setVaultKeyFile). Normal test runs do not use this file and
// keep the default DPAPI behavior.
if (process.platform === 'win32') {
  Object.defineProperty(process, 'platform', { value: 'linux' });
}
