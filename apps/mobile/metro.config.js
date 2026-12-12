const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(projectRoot);

// Watch all workspace packages in the pnpm monorepo
config.watchFolders = [monorepoRoot];

// Resolve modules from both the app and the hoisted monorepo root node_modules
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

// Support ESM `.js` relative import specifiers inside TypeScript workspace packages (e.g. `@nexus/core-schema`)
config.resolver.unstable_enablePackageExports = true;

module.exports = config;
