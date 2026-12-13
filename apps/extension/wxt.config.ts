import { defineConfig } from 'wxt';

// Any other API address the user enters in the popup. Granted one origin at a time,
// when the user saves it (`permissions.request`); nothing is granted up front.
const OPTIONAL_HOSTS = ['http://*/*', 'https://*/*'];

// Manifest V3 for Chrome and Edge; `wxt build -b firefox` produces the Firefox build.
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ manifestVersion }) => ({
    name: 'Quill',
    description: 'Grammar, spelling and tone suggestions as you type.',
    // storage: settings. activeTab: lets the popup read the address of the tab it was
    // opened on, for the per-site switch, without access to any other tab.
    permissions: ['storage', 'activeTab'],
    // The default API address. A pattern without a port matches every port.
    host_permissions: ['http://localhost/*', 'http://127.0.0.1/*'],
    // Manifest V2 (Firefox) lists optional hosts together with optional permissions.
    ...(manifestVersion === 2
      ? { optional_permissions: OPTIONAL_HOSTS }
      : { optional_host_permissions: OPTIONAL_HOSTS }),
  }),
});
