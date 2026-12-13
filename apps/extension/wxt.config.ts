import { defineConfig } from 'wxt';

// Manifest V3 for Chrome and Edge; `wxt build -b firefox` produces the Firefox build.
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Quill',
    description: 'Grammar, spelling and tone suggestions as you type.',
    permissions: ['storage'],
    // The default API address. A pattern without a port matches every port.
    host_permissions: ['http://localhost/*', 'http://127.0.0.1/*'],
  },
});
